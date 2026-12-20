import { ClaudeWorking, useClaudePill } from '../claude/Island'
import { PLACES } from '../places'
import { dHash } from '../route'
import { DIcon } from '../ui/icons'
import { SEATS, SEAT_NAME } from '../seats'
import { colValue, panelCols } from '../seatGroups'
import { useSeatGroups } from '../useSeatGroups'
import { useClock } from '../ui/useClock'
import { warsawDayTime } from '../ui/time'
import { useFrame } from './frame'
import { useNavModel, type NavItem } from './navModel'
import { openWorkflows, workflowsBadge } from './Workflows'
import { healthNote } from '../counts/glance'
import { useFrameCounts } from '../counts/useFrameCounts'
import { useDInbox } from '../counts/inbox'
import { useEffect, useRef, useState } from 'react'
import { glideStyle, useNavGlide } from './useNavGlide'
import { Glance } from './Glance'
import { PlacesNode } from './PlacesNode'
import { isBriefNative } from '../../ds/skin'
import { useWebAppearance } from '../../ds/appearance'

// The left panel, desktop, and the same content as the phone's drawer. Brand,
// the seat names once (Ivan · Rise · Arch) over the count columns, one line per place with its per-seat numbers
// on the right, the low nav with the Claude key at its foot, and the me/clock footer (it speaks only when a
// read failed). Places with nav 'hidden' (Intel, Claude) get no line here.

/** Under a place: only a failed read, said once. The numbers sit on the place's own line (NavCount). */
export function NavLineView({ item }: { item: NavItem }) {
  return item.failed > 0 ? <div className="d-navfail">{item.failed} failed</div> : null
}

/** A count that rolls in when its value really changes (Brief's numericText); the first value just appears. */
function Roll({ v }: { v: string }) {
  const prev = useRef(v)
  const [n, setN] = useState(0)
  useEffect(() => { if (prev.current !== v) { prev.current = v; setN(x => x + 1) } }, [v])
  return <span key={n} className="d-roll" data-rolled={n > 0 || undefined}>{v}</span>
}

/** On the place's line, right side: one number per seat under the Ivan · Rise · Arch header, or a short text.
 *  `total` (desktop, as Brief's native sidebar): one number for the place, the per-seat split in the tooltip. */
export function NavCount({ item, total = false }: { item: NavItem; total?: boolean }) {
  // Grouped (seatGroups): four columns, Ivan (Iván + Anna + Leah) · SwishDM · ARCH · RISE. A column adds
  // only its own seats' waiting counts; the tooltip spells the seats out.
  const sg = useSeatGroups()
  const l = item.line
  if (!l) return null
  if (l.kind === 'text') return <span className="d-nct" title={l.label}>{l.text}</span>
  const cols = panelCols(sg.on, sg.groups, SEATS, SEAT_NAME)
  if (total) {
    const unk = SEATS.some(s => l.failed[s] && l.numbers[s] == null)
    const wait = SEATS.some(s => l.numbers[s] == null && !l.failed[s])
    const sum = SEATS.reduce((a, s) => a + (l.numbers[s] ?? 0), 0)
    // Known work stays visible beside a failed or pending read; a failure never draws blank.
    const shown = sum > 0 ? `${sum}${unk ? '?' : ''}` : unk ? '?' : wait ? '…' : ''
    if (!shown) return null
    const sec = l.second ? SEATS.reduce<number | null>((a, s) => l.second!.numbers[s] == null ? a : (a ?? 0) + l.second!.numbers[s]!, null) : null
    const split = cols.map(c => { const v = colValue(c, l.numbers, l.failed); return `${c.name} ${v.failed && v.n == null ? 'could not read' : v.n ?? 'reading'}${c.tenants.length > 1 ? ` (${c.title.replace(/^[^(]*\(|\)$/g, '')})` : ''}` }).join(', ') + (sec != null && l.second ? `. ${sec} ${l.second.label}` : '')
    return <span className={`d-nt${sum > 0 ? ' d-hot' : ''}${unk ? ' d-unk' : ''}`} title={split} aria-label={`${l.label}: ${split}`}><Roll v={shown} /></span>
  }
  const cell = (c: (typeof cols)[number]) => {
    const v = colValue(c, l.numbers, l.failed)
    return v.failed && v.n == null ? { t: '?', c: 'd-unk', a: 'could not read' } : v.n == null ? { t: '…', c: 'd-wait', a: 'reading' } : { t: String(v.n), c: v.n > 0 ? 'd-hot' : '', a: String(v.n) }
  }
  return (
    <span className={`d-nc${sg.on ? ' d-grouped' : ''}`} aria-label={`${l.label}: ${cols.map(c => `${c.title} ${cell(c).a}`).join(', ')}`}>
      {cols.map(c => { const x = cell(c); return <i key={c.key} className={x.c} title={x.c === 'd-unk' ? 'Could not read this count' : c.title}>{x.t}</i> })}
    </span>
  )
}

/** The seat names, once, over the count columns (Ivan asked what "I R A" meant: now the names). */
export function SeatHead() {
  const sg = useSeatGroups()
  return <div className={`d-seathead${sg.on ? ' d-grouped' : ''}`} aria-hidden="true" data-seat-groups={sg.on ? sg.state : 'off'}>{panelCols(sg.on, sg.groups, SEATS, SEAT_NAME).map(c => <i key={c.key} title={c.title}>{c.label}</i>)}</div>
}

/** Desktop panel, grouped: the client names once over the count columns. */
function GroupHead() {
  const sg = useSeatGroups()
  return sg.on ? <SeatHead /> : null
}

/** The InboundOnSteroids wordmark (inboundonsteroids.com: INBOUND ON STEROIDS, "ON" heavy in red).
 *  Collapsed, only the ON mark shows (the site's favicon). */
export function Brand() {
  return (
    <div className="d-brand" aria-label="InboundOnSteroids inbox">
      <div className="d-mark d-mark-on" aria-hidden="true">ON</div>
      <div className="d-wordmark" aria-hidden="true"><span>INBOUND</span><span className="on">ON</span><span>STEROIDS</span></div>
    </div>
  )
}

export function MeFooter() {
  const now = useClock()
  const c = useFrameCounts()
  const inbox = useDInbox()
  const failed = c.ops.failed || c.bell.failed || c.alerts.failed || c.health.failed
  // Only a failed read speaks here, with Retry (the same resync verb as before).
  const resync = () => { c.refresh(); inbox.refresh() }
  return (
    <div className="d-me">
      <i aria-hidden="true">IM</i>
      <div>
        <b>Ivan Manfredi</b>
        <small>{warsawDayTime(now)}</small>
        {failed && <button type="button" className="d-sync d-sync-fail" data-verb="resync" onClick={resync} title="Read everything again">a read failed · Retry</button>}
      </div>
    </div>
  )
}

/** The Workflows key: opens automation health (not the bell), with today's corroborated number.
 *  Hidden on screen since 2026-10-08 (Ivan: "I don't need to see workflows"); the node stays in the
 *  desktop DOM because Brief's native View menu and badge read it through bridge.js. */
export function WorkflowsKey({ onOpen, hidden }: { onOpen?: () => void; hidden?: boolean }) {
  const c = useFrameCounts()
  const badge = workflowsBadge(c)
  const note = c.health.value ? healthNote(c.health.value) : ''
  return (
    <button type="button" data-verb="workflows" hidden={hidden} style={hidden ? { display: "none" } : undefined} title={note || undefined} onClick={() => { onOpen?.(); openWorkflows() }}>
      <DIcon name="workflows" /><span>Workflows</span>{badge && <em className="d-wfn">{badge}</em>}
    </button>
  )
}

function PlaceLink({ i, on, min }: { i: NavItem; on: boolean; min: boolean }) {
  // Grouped: one number per client group (never one total across clients); the old layout keeps the one total.
  const grouped = useSeatGroups().on
  return (
    <a href={dHash(i.id)} className={on ? 'd-on' : undefined} aria-current={on ? 'page' : undefined} title={min ? i.label : undefined}>
      <DIcon name={PLACES[i.id].icon} /><span>{i.label}</span>{!(grouped && min) && <NavCount item={i} total={!grouped} />}
      {min && i.failed > 0 && <em className="d-side-pip" aria-label={`${i.failed} failed`}>!</em>}
    </a>
  )
}

/** The Claude key (daily-brief-trim Task 6.2): Claude left the nav, so the drawer opens from here or ⌘J.
 *  On the Claude workspace (the place, Brief 4 `claude` section) it goes to the composer, as ⌘J does. */
function ClaudeKey() {
  const f = useFrame()
  const pill = useClaudePill()
  return (
    <button type="button" className="d-claude-key" data-verb="claude" aria-label="Claude" aria-keyshortcuts="Meta+J" aria-pressed={f.claudeShown}
      aria-describedby={pill ? 'd-claude-key-pill' : undefined} title="Claude (⌘J)" onClick={f.toggleClaude}>
      <DIcon name="claude" /><span>Claude</span><ClaudeWorking id="d-claude-key-pill" />
      {!pill && <kbd className="d-kh" aria-hidden="true">⌘J</kbd>}
    </button>
  )
}

function ThemeToggle() {
  const { mode, toggle } = useWebAppearance()
  if (isBriefNative()) return null
  const isDark = mode === 'dark'
  return (
    <button
      type="button"
      className="d-side-theme"
      data-verb="theme-toggle"
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={isDark ? 'Switch to Daylight mode' : 'Switch to Studio Noir dark mode'}
      onClick={toggle}
    >
      {isDark ? (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
        </svg>
      ) : (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
        </svg>
      )}
    </button>
  )
}

export function Side({ min = false, setMin }: { min?: boolean; setMin?: (m: boolean) => void }) {
  const f = useFrame()
  const { items } = useNavModel()
  const main = items.filter(i => PLACES[i.id].nav === 'main')
  const low = items.filter(i => PLACES[i.id].nav === 'low')
  const fold = min ? 'Expand the panel' : 'Collapse the panel'
  const at = `${f.route.place}/${f.route.sub ?? ''}/${f.route.query.toString()}/${min}`
  const top = useNavGlide(at)
  const sys = useNavGlide(at)
  const pills = (g: ReturnType<typeof useNavGlide>) => <>
    <i className="d-glide d-glide-hov" aria-hidden="true" data-on={g.hov ? '' : undefined} style={glideStyle(g.hov)} />
    <i className="d-glide d-glide-sel" aria-hidden="true" data-on={g.sel ? '' : undefined} style={glideStyle(g.sel)} />
  </>
  return (
    <aside className={`d-side${min ? ' d-side-min' : ''}`} aria-label="Places">
      <div className="d-side-top">
        <Brand />
      </div>
      {!min && <div className="d-navgroup" role="presentation">Workspace</div>}
      {!min && <GroupHead />}
      <nav className="d-nav" data-glide={top.ready ? 'ready' : ''} ref={top.ref} onPointerOver={top.onPointerOver} onPointerLeave={top.onPointerLeave}>
        {pills(top)}
        {main.map(i => (
          <div key={i.id} className="d-navi">
            {!min && i.id === 'ops' && <div className="d-navsubgrp" role="presentation">Operations</div>}
            {!min && i.id === 'intel' && <div className="d-navsubgrp" role="presentation">Tools</div>}
            <PlaceLink i={i} on={f.route.place === i.id} min={min} />
            <NavLineView item={i} />
          </div>
        ))}
      </nav>
      {isBriefNative() && <><Glance dataOnly /><PlacesNode /></>}
      <div className="d-low-wrap">
      {!min && <div className="d-navgroup" role="presentation">System</div>}
      <nav className="d-nav d-low" data-glide={sys.ready ? 'ready' : ''} ref={sys.ref} onPointerOver={sys.onPointerOver} onPointerLeave={sys.onPointerLeave}>
        {pills(sys)}
        <WorkflowsKey hidden />
        {low.map(i => (
          <div key={i.id} className="d-navi">
            <a href={dHash(i.id)} className={f.route.place === i.id ? 'd-on' : undefined} aria-current={f.route.place === i.id ? 'page' : undefined} title={min ? i.label : undefined}>
              <DIcon name={PLACES[i.id].icon} /><span>{i.label}</span>
            </a>
            {i.failed > 0 && <div className="d-navfail">{i.failed} failed</div>}
          </div>
        ))}
        <ClaudeKey />
      </nav>
      </div>
      {/* The fold sits with the me line at the foot, as Brief's native sidebar keeps it in its tool row,
          so the wordmark has the whole brand row. */}
      <div className="d-side-foot">
        <MeFooter />
        <ThemeToggle />
        {setMin && (
          <button type="button" className="d-side-fold" data-verb="side-fold" aria-pressed={min}
            aria-label={fold} title={`${fold} (⌘\\)`} onClick={() => setMin(!min)}>
            <DIcon name={min ? 'foldOut' : 'foldIn'} />
          </button>
        )}
      </div>
    </aside>
  )
}
