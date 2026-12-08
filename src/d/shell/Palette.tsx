import { useBrainMembers } from '../../hooks/useBrainMembers'
import { freshMemberHits, memberSearchRows, withSearchHits } from '../../lib/crossSearch'
import { useEffect, useMemo, useRef, useState } from 'react'
import { CommandPalette, type FindState } from '../../exp/v2c/CommandPalette'
import type { WbCommand } from '../../exp/v2c/commandSource'
import { CROSS_MIN, crossSearch, crossSearchOtherLanes, type CrossHit, type CrossResults, type LaneCount } from '../../lib/crossSearch'
import { CONTENT_LANES, type ContentLane } from '../../lib/content'
import { visibleOnly } from '../../lib/hiddenClients'
import type { IconName } from '../../ds'
import { PLACES, PLACE_ORDER, type PlaceId } from '../places'
import { dHash, hitHash } from '../route'
import { seatOf } from '../seats'
import { seatKeyOf, threadStart } from '../seatGroups'
import { useSeatGroups } from '../useSeatGroups'
import { readSeat } from '../dms/SeatSquares'
import { peopleFromThreads } from '../../exp/v2c/commandVerbs'
import { useDInbox } from '../counts/inbox'
import { usePageCommands } from './commands'
import { layerCommands, openKeySheet, useLayerBulk } from './Layer'

// ⌘K: TODAY'S COMMAND PALETTE (exp/v2c/CommandPalette + lib/crossSearch),
// mounted with D's own vocabulary plus today's command layer (shell/Layer.tsx):
// the Move / Select / Act / Open bands over any old view's rows on screen, the
// shortcut sheet, the People band (every loaded conversation by name, desktop,
// as today), every page's registered commands, and Go to each place and each
// old job that now lives inside one (Magnets, Styles, Strategy, Orbit, Money).
// The search opens on the lane the page is showing.
//
// A picked search hit lands on the D place that holds it:
//   conversation -> #exp/d/dms?thread=<prospect>
//   draft        -> #exp/d/content?draft=<id>&lane=<lane>
//   magnet       -> #exp/d/content/magnets?magnet=<id>&lane=<lane>
// and a `d-open` window event carries the hit for a page already on screen.

const EMPTY: CrossResults = {
  hits: [], counts: { dm: 0, draft: 0, magnet: 0 } as CrossResults['counts'], lane: 'ivan', failed: [],
}
const DEBOUNCE = 220

/** One row per id: the first (a page's own) wins. */
function dedupe(cmds: WbCommand[]): WbCommand[] {
  const seen = new Set<string>()
  return cmds.filter(c => (seen.has(c.id) ? false : (seen.add(c.id), true)))
}

const PLACE_ICON: Record<PlaceId, IconName> = {
  home: 'home', lanes: 'sends', dms: 'dms', content: 'content', ops: 'ops', sales: 'sales', intel: 'video', claude: 'ask', settings: 'settings',
}

type Props = {
  onClose: () => void
  navigate: (hash: string) => void
  toggleClaude: () => void
  openBell: () => void
  lane?: ContentLane
  desktop?: boolean
}

/** Places inside a place: today's jobs that D keeps under a sub. */
const GO_SUBS: { id: string; title: string; icon: IconName; hash: string }[] = [
  { id: 'go.x', title: 'Go to X', icon: 'quote', hash: dHash('content', 'x') },
  { id: 'go.magnets', title: 'Go to Magnets', icon: 'content', hash: dHash('content', 'magnets') },
  { id: 'go.styles', title: 'Go to Styles', icon: 'content', hash: dHash('content', 'styles') },
  { id: 'go.strategy', title: 'Go to Strategy', icon: 'content', hash: dHash('content', 'strategy') },
  { id: 'go.orbit', title: 'Go to Orbit', icon: 'sales', hash: dHash('sales', 'orbit') },
  { id: 'go.money', title: 'Go to Money', icon: 'settings', hash: dHash('settings', 'money') },
]

/** The lane the page on screen is showing (`?lane=` or `?seat=`, else the DMs page's remembered seat), for the search's first lane. */
export function laneOnScreen(hash: string, stored: string | null = readSeat()): ContentLane {
  const [path, query = ''] = hash.split('?')
  const q = new URLSearchParams(query)
  const onDms = /^#exp\/d\/dms(?:[/]|$)/.test(path)
  // An empty or blank parameter (?seat= or ?seat=%20) is absent, never the answer.
  const p = (k: string) => (q.get(k) ?? '').trim()
  const v = p('lane') || p('seat') || p('group') || (onDms ? (stored ?? '').trim() : '')
  // A LinkedIn seat key (swishdm_zeke) or a group (?group=swishdm) searches its client's lane.
  const g = v
  return g === 'risedtc' || g === 'rise' ? 'risedtc' : g === 'arch' ? 'arch' : g === 'swishdm' || g === 'swishdm_zeke' ? 'swishdm' : 'ivan'
}

export function DPalette({ onClose, navigate, toggleClaude, openBell, lane: startLane = laneOnScreen(location.hash), desktop = true }: Props) {
  const page = usePageCommands()
  const inbox = useDInbox()
  const runBulk = useLayerBulk()
  // Read once when the palette opens (it mounts on open), as today's layer did.
  const [layer] = useState(() => layerCommands({ page: [], openSheet: openKeySheet, closeTop: () => {}, runBulk }))
  // Live: the inbox may still be landing when the palette opens. Off the DMs page the frame's inbox
  // holds only the Needs-you conversations: the People band asks for the whole history (counts/inbox).
  const askAll = inbox.askAll
  useEffect(() => { if (desktop) askAll() }, [desktop, askAll])
  const people = useMemo(() => (desktop ? peopleFromThreads(inbox.threads) : []), [desktop, inbox.threads])
  // Each person's seat, so Open lands on that seat's list and not the remembered one.
  // Grouped (seatGroups): the person's own LinkedIn seat (Zeke inside SwishDM); a row whose seat is not proven
  // opens on its client's All. Old layout: the tenant, as before.
  const sg = useSeatGroups()
  const personSeat = useMemo(() => new Map(inbox.threads.map(t => {
    if (!sg.on) return [t.prospect_id, seatOf(t.client_id)] as const
    const k = seatKeyOf({ client_id: t.client_id, prospect_id: t.prospect_id, startedAt: threadStart(t) }, sg.own, sg.groups)
    return [t.prospect_id, k === 'unresolved' ? null : k] as const
  })), [inbox.threads, sg.on, sg.own, sg.groups])
  const groupCmds = useMemo<WbCommand[]>(() => !sg.on ? [] : sg.groups.flatMap(g => [
    { id: `go.dms.group.${g.key}`, title: `DMs: ${g.label}`, group: 'Go', icon: PLACE_ICON.dms, key: null, hint: `${g.label}: ${g.seats.map(x => x.name).join(', ')}.`, ready: true, run: () => navigate(dHash('dms', null, { group: g.key })) },
    { id: `go.lanes.group.${g.key}`, title: `Lanes: ${g.label}`, group: 'Go', icon: PLACE_ICON.lanes, key: null, hint: `${g.label}: one card per seat.`, ready: true, run: () => navigate(dHash('lanes', null, { group: g.key })) },
    ...(g.seats.length > 1 ? g.seats.map<WbCommand>(x => ({ id: `go.dms.seat.${x.key}`, title: `DMs: ${x.full}`, group: 'Go', icon: PLACE_ICON.dms, key: null, hint: `${g.label} · ${x.name}’s conversations only.`, ready: true, run: () => navigate(dHash('dms', null, { seat: x.key })) })) : []),
  ]), [sg.on, sg.groups, navigate])
  const [q, setQ] = useState('')
  const [lane, setLane] = useState<ContentLane>(startLane)
  const [res, setRes] = useState<CrossResults>(EMPTY)
  const [busy, setBusy] = useState(false)
  const [elsewhere, setElsewhere] = useState<LaneCount[]>([])
  const [memberRevision, setMemberRevision] = useState(0)
  const seq = useRef(0)
  const visibilityEpoch = useRef(0)
  const fullAccepted = useRef(false)
  const fullPendingEpoch = useRef<number | null>(null)
  useBrainMembers(memberSearchRows(res.hits), () => { fullAccepted.current = false; ++visibilityEpoch.current; ++seq.current; setRes(r => withSearchHits(r, r.hits.filter(h => h.cb34_p2_member !== true))) }, (fresh, checkedIds) => {
    if (fullAccepted.current) return true
    if (fullPendingEpoch.current === visibilityEpoch.current) return false
    setBusy(false)
    const ids = new Set(checkedIds)
    setRes(r => withSearchHits(r, [...r.hits.filter(h => !ids.has(h.id) || h.surface !== 'draft'), ...freshMemberHits(fresh, q, lane)]))
  }, lane + ':' + q, true, () => {}, () => fullPendingEpoch.current === visibilityEpoch.current)

  useEffect(() => {
    const refresh = () => { ++seq.current; setRes(r => withSearchHits(r, r.hits.filter(h => h.cb34_p2_member !== true))); setMemberRevision(n => n + 1) }
    window.addEventListener('wb-rows-changed', refresh)
    return () => window.removeEventListener('wb-rows-changed', refresh)
  }, [])



  useEffect(() => {
    const term = q.trim()
    if (term.length < CROSS_MIN) { setRes(EMPTY); setElsewhere([]); setBusy(false); return }
    setRes(r => withSearchHits(r, r.hits.filter(h => h.cb34_p2_member !== true)))
    setBusy(true)
    const epoch = visibilityEpoch.current
    fullAccepted.current = false
    fullPendingEpoch.current = epoch
    const mine = ++seq.current
    const t = window.setTimeout(() => {
      void crossSearchOtherLanes(term, lane, visibleOnly(CONTENT_LANES)).then(c => { if (seq.current === mine && epoch === visibilityEpoch.current) setElsewhere(c) }).catch(() => {})
      void crossSearch(term, lane).then(r => {
        if (seq.current !== mine || epoch !== visibilityEpoch.current) return
        fullAccepted.current = true; fullPendingEpoch.current = null
        setRes(r); setBusy(false)
      }).catch(() => {
        if (seq.current !== mine || epoch !== visibilityEpoch.current) return
        fullPendingEpoch.current = null
        setRes({ ...EMPTY, lane, failed: ['anything'] }); setBusy(false)
      })
    }, DEBOUNCE)
    return () => { ++seq.current; window.clearTimeout(t) }
  }, [q, lane, memberRevision])

  const find: FindState = { ...res, lane, q, busy, elsewhere, setLane }

  const cmds = useMemo<WbCommand[]>(() => dedupe([
    ...page,
    ...layer,
    {
      id: 'claude.toggle', title: 'Ask Claude', group: 'Claude', icon: 'ask', key: '⌘J',
      hint: 'Opens the Claude drawer beside the page. Asking never sends anything.', ready: true, run: toggleClaude,
    },
    {
      id: 'go.alerts', title: 'Open alerts', group: 'Go', icon: 'bell', key: null,
      hint: 'The bell: system alerts, then every notification by day.', ready: true, run: openBell,
    },
    ...PLACE_ORDER.map<WbCommand>(id => ({
      id: `go.${id}`, title: `Go to ${PLACES[id].label}`, group: 'Go', icon: PLACE_ICON[id], key: null,
      hint: `Opens ${PLACES[id].label}.`, ready: true, run: () => navigate(dHash(id)),
    })),
    ...groupCmds,
    ...GO_SUBS.map<WbCommand>(g => ({
      id: g.id, title: g.title, group: 'Go', icon: g.icon, key: null, hint: `Opens ${g.title.slice(6)}.`, ready: true, run: () => navigate(g.hash),
    })),
    {
      id: 'move.sheet', title: 'Keyboard shortcuts', group: 'Move', icon: 'list', key: '?',
      hint: 'Every key the frame and this page answer to.', ready: true, run: openKeySheet,
    },
    ...people.map<WbCommand>(p => ({
      id: `person.${p.id}`, title: `Open ${p.name}`, group: 'People', icon: 'person', key: null,
      hint: p.sub, search: p.search, ready: true, run: () => navigate(dHash('dms', null, personSeat.get(p.id) ? { seat: personSeat.get(p.id)!, thread: p.id } : { thread: p.id })),
    })),
  ]), [page, layer, people, personSeat, groupCmds, toggleClaude, openBell, navigate])

  const pick = (h: CrossHit) => {
    window.dispatchEvent(new CustomEvent('d-open', { detail: h }))
    navigate(hitHash(h))
  }

  return <CommandPalette cmds={cmds} find={find} onQuery={setQ} onPick={pick} onClose={onClose} />
}
