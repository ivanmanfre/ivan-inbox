// The page's answer row, folder bar (Conversations / Email / Likely spam, tokens, health line)
// and the bulk bar for selected rows.
import type { Thread } from '../../lib/inbox'
import { dmNumbers, type FrameCounts } from '../counts/useFrameCounts'
import { SEATS, SEAT_NAME, type Seat } from '../seats'
import { groupSum, groupTenants, type GroupDef } from '../seatGroups'
import { AnswerRow, N } from '../ui/AnswerRow'
import { Btn } from '../ui/Key'
import { warsawHm } from '../ui/time'
import type { Mode } from './Column'
import { spamCount, type SeatView } from './model'
import { TokenBar } from './Search'
import type { DmsData } from './useDmsData'
import type { FilterToken } from '../../lib/filterTokens'

/** "No draft yet: Rise 1, Arch 2." or null: work Ivan must start (the headline's sub line). */
export function noDraftLine(views: Record<Seat, SeatView>): string | undefined {
  const nd = SEATS.map(s => views[s].nodraft.length)
  return nd.some(Boolean) ? `No draft yet: ${SEATS.flatMap((s, i) => (nd[i] ? [`${SEAT_NAME[s]} ${nd[i]}`] : [])).join(', ')}.` : undefined
}

export function Headline({ mode, views, counts, tools, noSub = false, phone = false, groups }: { phone?: boolean; mode: Mode; views: Record<Seat, SeatView>; counts: FrameCounts; tools?: React.ReactNode
  /** Brief 4: the sub line is drawn by the page's band tools instead. */ noSub?: boolean
  /** Grouped DMs: the needs line names the four groups (each the sum of its seats' needs you). */ groups?: readonly GroupDef[] }) {
  const needs = dmNumbers(counts, 'needs')
  // Grouped: Likely spam and Email name the client groups (each its own tenants' rows), never one seat for a client.
  if (groups && (mode === 'spam' || mode === 'email')) {
    const per = groups.map(g => ({ g, n: groupTenants(g).reduce((a, t) => a + (mode === 'spam' ? spamCount(views[t]) : views[t].emailWaiting.length), 0) }))
    return <AnswerRow title={<>{mode === 'spam' ? 'Likely spam' : 'Email waiting on you'}: {per.map((x, i) => <span key={x.g.key}>{i > 0 ? ', ' : ''}{x.g.label} <N v={x.n} /></span>)}.</>} tools={tools} />
  }
  if (groups && mode === 'conversations') {
    const per = groups.map(g => ({ g, n: groupSum(g, needs) }))
    const said = per.map(x => `${x.g.label} ${x.n ?? 'unknown'}`).join(', ')
    return <AnswerRow title={<><span className="dm-needs-prose">Needs you: {per.map((x, i) => <span key={x.g.key}>{i > 0 ? ', ' : ''}{x.g.label} <N v={x.n} /></span>)}.</span>{phone && <span className="dm-needs-counts" aria-label={`Needs you: ${said}`}>
      <span className="dm-needs-label">Needs you</span>
      {per.map(x => <span key={x.g.key} className="dm-needs-seat"><i>{x.g.label[0]}</i><N v={x.n} /><small>{x.g.label}</small></span>)}
    </span>}</>} sub={noSub ? undefined : noDraftLine(views)} tools={tools} />
  }
  if (mode === 'spam') {
    return <AnswerRow title={<>Likely spam: <N v={spamCount(views.risedtc)} /> Mattan's, <N v={spamCount(views.arch)} /> Davorin's, <N v={spamCount(views.swishdm)} /> Jonathan's.</>} tools={tools} />
  }
  if (mode === 'email') {
    return <AnswerRow title={<>Email waiting on you: <N v={views.ivan.emailWaiting.length} /> yours, <N v={views.risedtc.emailWaiting.length} /> Mattan's, <N v={views.arch.emailWaiting.length} /> Davorin's, <N v={views.swishdm.emailWaiting.length} /> Jonathan's.</>} tools={tools} />
  }
  // One headline; the sub line only when a thread still has no draft (work Ivan must start).
  const sub = noSub ? undefined : noDraftLine(views)
  return <AnswerRow title={<><span className="dm-needs-prose">Needs you: <N v={needs.ivan} /> yours, <N v={needs.risedtc} /> Mattan's, <N v={needs.arch} /> Davorin's, <N v={needs.swishdm} /> Jonathan's.</span>{phone && <span className="dm-needs-counts" aria-label={`Needs you: ${needs.ivan ?? 'unknown'} yours, ${needs.risedtc ?? 'unknown'} Mattan's, ${needs.arch ?? 'unknown'} Davorin's, ${needs.swishdm ?? 'unknown'} Jonathan's`}>
    <span className="dm-needs-label">Needs you</span>
    <span className="dm-needs-seat"><i>I</i><N v={needs.ivan} /><small>yours</small></span>
    <span className="dm-needs-seat"><i>M</i><N v={needs.risedtc} /><small>Mattan</small></span>
    <span className="dm-needs-seat"><i>D</i><N v={needs.arch} /><small>Davorin</small></span>
    <span className="dm-needs-seat"><i>J</i><N v={needs.swishdm} /><small>Jonathan</small></span>
  </span>}</>} sub={sub} tools={tools} />
}

export function Health({ data }: { data: DmsData }) {
  if (data.error && data.loadedAt == null && !data.threads.length) return null
  if (data.error) return <span className="dm-live dm-live-bad">Could not refresh{data.loadedAt ? ` · last read ${warsawHm(data.loadedAt)}` : data.cachedAt ? ` · saved copy ${warsawHm(data.cachedAt)}` : ''} <Btn verb="retry" onClick={data.refreshAll}>Retry</Btn></span>
  // Live and fresh says nothing (the time stays in the tooltip); only a saved copy, a read or a failure speaks.
  if (data.loadedAt) return <span className="dm-live" title={`Live · read ${warsawHm(data.loadedAt)}`} />
  if (data.priorityAt) return <span className="dm-live" title="Needs you and Coming up are live; older history is still loading">Needs-you read {warsawHm(data.priorityAt)} · older history follows</span>
  if (data.fromCache) return <span className="dm-live">Saved copy{data.cachedAt ? ` from ${warsawHm(data.cachedAt)}` : ''} · reading…</span>
  return <span className="dm-live">Reading…</span>
}

/** Any thread in the list carries an unread inbound (the same signal as a row's dot). */
export function anyUnread(ts: readonly Thread[]): boolean {
  return ts.some(t => t.unread > 0)
}

const Dot = ({ on }: { on: boolean }) => on ? <span className="dm-fdot" role="img" aria-label="unread" /> : null

export function Folders({ folder, setFolder, views, phone, v4 }: { folder: string | null; setFolder: (f: string | null) => void; views: Record<Seat, SeatView>; phone?: boolean
  /** Brief 4: counts move to the tooltip and the label; "Likely " can drop at narrow widths. */ v4?: boolean }) {
  // Waiting only (emailFolder.ts): an old archived reply nobody stamped read never lights it.
  const spamDot = anyUnread(views.risedtc.spam) || anyUnread(views.arch.spam) || anyUnread(views.swishdm.spam)
  if (v4) {
    const spamN = `Rise ${spamCount(views.risedtc)}, Arch ${spamCount(views.arch)}, SwishDM ${spamCount(views.swishdm)}`
    return (
      <span className={`dm-folders dx-folders${phone ? ' dm-folders-phone' : ''}`} role="tablist" aria-label="Folders">
        <button type="button" role="tab" aria-selected={!folder} className={`dm-fd${!folder ? ' dm-on' : ''}`} onClick={() => setFolder(null)}>Conversations</button>
        <button type="button" role="tab" aria-selected={folder === 'spam'} className={`dm-fd${folder === 'spam' ? ' dm-on' : ''}`} onClick={() => setFolder('spam')} data-unread={spamDot ? 'true' : undefined}
          title={`Likely spam: ${spamN}`} aria-label={`Likely spam${spamDot ? ', unread' : ''}. ${spamN}`}>
          <Dot on={spamDot} /><span className="dx-long">Likely </span>spam
        </button>
      </span>
    )
  }
  return (
    <span className={`dm-folders${phone ? ' dm-folders-phone' : ''}`} role="tablist" aria-label="Folders">
      <button type="button" role="tab" aria-selected={!folder} className={`dm-fd${!folder ? ' dm-on' : ''}`} onClick={() => setFolder(null)}>Conversations</button>
      <button type="button" role="tab" aria-selected={folder === 'spam'} className={`dm-fd${folder === 'spam' ? ' dm-on' : ''}`} onClick={() => setFolder('spam')} data-unread={spamDot ? 'true' : undefined}>
        <Dot on={spamDot} />Likely spam <small>Rise <b>{spamCount(views.risedtc)}</b> Arch <b>{spamCount(views.arch)}</b></small>
      </button>
    </span>
  )
}

export function Bar({ folder, setFolder, views, tokens, setTokens, data }: {
  folder: string | null; setFolder: (f: string | null) => void; views: Record<Seat, SeatView>
  tokens: FilterToken[]; setTokens: (t: FilterToken[]) => void; data: DmsData
}) {
  return (
    <div className="dm-bar">
      <Folders folder={folder} setFolder={setFolder} views={views} />
      <span className="dm-sep" />
      <TokenBar tokens={tokens} setTokens={setTokens} />
      <span className="dm-grow" />
      <Health data={data} />
    </div>
  )
}

export function BulkBar({ checked, byId, clear, onDiscard }: { checked: Set<string>; byId: ReadonlyMap<string, Thread>; clear: () => void; onDiscard: (ts: Thread[]) => void }) {
  if (!checked.size) return null
  const ts = [...checked].map(id => byId.get(id)).filter((t): t is Thread => Boolean(t))
  const withDraft = ts.filter(t => t.draft)
  return (
    <div className="dm-bulk" role="region" aria-label="Selected conversations">
      <span><b>{checked.size}</b> selected{withDraft.length !== ts.length ? ` · ${withDraft.length} with a draft` : ''}</span>
      <Btn verb="bulk-discard" disabled={!withDraft.length} onClick={() => onDiscard(withDraft)}>Discard {withDraft.length} draft{withDraft.length === 1 ? '' : 's'}</Btn>
      <Btn verb="bulk-clear" onClick={clear}>Clear</Btn>
    </div>
  )
}
