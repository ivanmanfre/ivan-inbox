import { useMemo, useState } from 'react'
import { dHash } from '../route'
import { Btn } from '../ui/Key'
import { Empty, Failed, Skeleton } from '../ui/states'
import type { AnnaRead } from './anna'
import type { SeatActivity } from './acceptShift'
import { acceptPct, arrow, posterPct, recentPct, recentShift } from './acceptShift'
import type { HarvestLiveStatus } from './useLanesLive'
import { HarvestLogs, HarvestPill } from './v4/HarvestLogs'
import { SeatInsights, analyzeSeat } from './v4/SeatInsights'
import { STUDIO_NAME, type StudioSeat } from '../seats'
import './anna.css'

const at = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const profile = (value: string) => /^https:\/\/(?:www\.)?linkedin\.com\/in\//i.test(value) ? value : undefined

type EventFilter = 'all' | 'replied' | 'accepted' | 'pending' | 'error'

export function AnnaLane({
  read,
  refresh,
  control,
  seat = 'anna',
  activity,
  harvest,
  waiting,
  now = Date.now(),
}: {
  read: AnnaRead
  refresh: () => void
  control: (enabled: boolean) => void
  seat?: StudioSeat
  activity?: SeatActivity | null
  harvest?: HarvestLiveStatus | null
  waiting?: number | null
  now?: number
}) {
  const s = read.value
  const who = STUDIO_NAME[seat]
  const [filter, setFilter] = useState<EventFilter>('all')

  const acc3d = activity ? recentPct(activity) : null
  const acc3dShift = activity ? recentShift(activity) : 0
  const acc7d = activity ? acceptPct(activity) : null
  const posters = activity ? posterPct(activity) : null
  const pct = s && s.daily_cap > 0 ? Math.max(0, Math.min(100, Math.round((s.sent_today / s.daily_cap) * 100))) : 0
  // The last send got no clear answer. The lane looks it up on LinkedIn and can switch itself back on, and the
  // database refuses "Resume lane" until then, so the one useful choice here is to keep it off.
  const unclear = !!s && !s.enabled && /^(manual_reply|invite)_uncertain:/.test(s.pause_reason ?? '')

  const analysis = useMemo(() => {
    if (!s) return null
    return analyzeSeat({
      seatKey: seat,
      name: who,
      isStudio: true,
      enabled: s.enabled,
      pauseReason: s.pause_reason,
      stateWord: !s.enabled ? 'Paused' : s.pause_reason ? 'On hold' : 'Enabled',
      invSent: s.sent_today,
      invCap: s.daily_cap,
      ready: s.qualified_queued,
      pending: s.pending,
      accepted: s.accepted,
      replied: s.replied,
      waiting,
      activity,
      harvest,
    })
  }, [activity, harvest, s, seat, waiting, who])

  const filteredEvents = useMemo(() => {
    if (!s) return []
    if (filter === 'all') return s.events
    if (filter === 'error') return s.events.filter(e => Boolean(e.error))
    if (filter === 'replied') return s.events.filter(e => Boolean(e.last_reply_at) || e.status === 'replied')
    if (filter === 'accepted') return s.events.filter(e => Boolean(e.accepted_at) || e.status === 'accepted')
    return s.events.filter(e => !e.accepted_at && !e.last_reply_at && !e.error)
  }, [filter, s])

  const counts = useMemo(() => {
    const ev = s?.events ?? []
    return {
      all: ev.length,
      replied: ev.filter(e => Boolean(e.last_reply_at) || e.status === 'replied').length,
      accepted: ev.filter(e => Boolean(e.accepted_at) || e.status === 'accepted').length,
      pending: ev.filter(e => !e.accepted_at && !e.last_reply_at && !e.error).length,
      error: ev.filter(e => Boolean(e.error)).length,
    }
  }, [s])

  const toneClass = !s?.enabled ? 'dim' : s.pause_reason ? 'warn' : 'live'

  return (
    <section className="dl4-seat anna-lane dl5-studio" data-seat={seat} aria-label={`${who}’s LinkedIn lane`}>
      <div className="dl4-filter">
        <div className="dl5-studio-title">
          <b>{who}’s LinkedIn</b>
          {harvest && (harvest.active || harvest.feeding) && <HarvestPill status={harvest} now={now} compact />}
        </div>
        <Btn verb={`${seat}-refresh`} onClick={refresh} disabled={read.busy}>Refresh</Btn>
      </div>

      {read.error && <Failed what={`${who}’s current lane status`} detail={read.error} onRetry={refresh} />}
      {!s && !read.error && <Skeleton label={`Reading ${who}’s lane`} />}

      {s && (
        <>
          <div className="dl4-panel anna-control dl5-studio-hero">
            <div className="dl5-studio-hero-main">
              <div className="dl5-studio-hero-head">
                <span className="dl4-avatar" aria-hidden="true">{who[0]}</span>
                <b>{s.enabled ? s.pause_reason ? 'Lane on hold' : 'Lane enabled' : 'Lane paused'}</b>
                <span className={`dl4-pill dl4-${toneClass}`}>
                  {s.sent_today}/{s.daily_cap} today ({pct}%)
                </span>
              </div>
              <div className="dl5-track dl5-studio-track" aria-hidden="true">
                <div className={`dl5-fill dl5-fill-${toneClass}`} style={{ width: `${pct}%` }} />
              </div>
              <p>Up to {s.daily_cap} invitations a day. Replies appear in {who}’s DMs.</p>
              <p>Pausing also holds queued manual replies. Acceptance and reply updates continue.</p>
              {s.pause_reason && <p className="dl4-warn">{s.pause_reason.replaceAll('_', ' ')}</p>}
              {unclear && <p>LinkedIn gave no clear answer to the last send. The lane checks if it went out and can switch itself back on. If it is still paused after an hour, it needs a person.</p>}
              <small>
                {read.error ? 'Last reading · may be out of date. ' : ''}
                {s.last_sync_at ? `Last synced ${at(s.last_sync_at)}` : 'No sync recorded yet.'}
              </small>
            </div>

            <div className="dl5-studio-hero-side">
              {activity && (acc3d != null || acc7d != null || posters != null) && (
                <div className="dl5-inline-acc" aria-label="Acceptance and posters snapshot">
                  <div className="dl5-inline-acc-cell" title="Accepted within 24h of invites sent 1–4 days ago">
                    <small>Accept 3d</small>
                    <b className={acc3dShift < 0 ? 'dl4-acc-down' : acc3dShift > 0 ? 'dl4-acc-up' : undefined}>
                      {acc3d == null ? '—' : `${acc3d}%`}{acc3dShift !== 0 ? ` ${arrow(acc3dShift)}` : ''}
                    </b>
                  </div>
                  <div className="dl5-inline-acc-cell" title="Share of recent invitees who posted in the 30 days before the invite">
                    <small>Posters</small>
                    <b>{posters == null ? '—' : `${posters}%`}</b>
                  </div>
                  <div className="dl5-inline-acc-cell" title="Accepted within 72h on matured invites (3–10 days old)">
                    <small>Accept 7d</small>
                    <b>{acc7d == null ? '—' : `${acc7d}%`}</b>
                  </div>
                </div>
              )}
              <Btn verb={`${seat}-toggle`} disabled={read.busy || !!read.error} onClick={() => control(!s.enabled && !unclear)}>
                {read.busy ? 'Saving…' : s.enabled ? 'Pause lane' : unclear ? 'Keep paused' : 'Resume lane'}
              </Btn>
            </div>
          </div>

          <div className="dl4-kpis anna-kpis">
            {([
              ['Invited today', s.sent_today],
              ['Awaiting acceptance', s.pending],
              ['Accepted', s.accepted],
              ['Replied', s.replied],
              ['Qualified queue', s.qualified_queued],
            ] as const).map(([label, n]) => (
              <div className="dl4-kpi" key={label}>
                <small>{label}</small>
                <strong className="anna-number">{n}</strong>
              </div>
            ))}
          </div>

          {analysis && <SeatInsights analysis={analysis} seatName={who} />}

          {harvest && (
            <HarvestLogs
              client="ivan"
              status={harvest}
              now={now}
              title="Shared intake harvesting & collected leads"
              note={`Fresh qualified leads harvested into the shared Ivan-group pipeline feeding ${who}’s queue.`}
            />
          )}

          <section className="dl4-panel" aria-label={`${who}’s invitation activity`}>
            <div className="dl5-studio-act-head">
              <h2>Invitation activity</h2>
              {s.events.length > 0 && (
                <div className="dl5-studio-filters" role="tablist" aria-label="Filter invitation activity">
                  {([
                    ['all', 'All', counts.all],
                    ['replied', 'Replied', counts.replied],
                    ['accepted', 'Accepted', counts.accepted],
                    ['pending', 'Pending', counts.pending],
                    ...(counts.error > 0 ? [['error', 'Errors', counts.error] as const] : []),
                  ] as const).map(([id, label, n]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={filter === id}
                      className={`dl5-sfilter${filter === id ? ' dl5-sfilter-on' : ''}`}
                      onClick={() => setFilter(id)}
                    >
                      {label} <span>{n}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            {!s.events.length ? (
              <Empty title="No invitation activity yet." reason="Sent invitations, acceptances and replies will appear here." />
            ) : !filteredEvents.length ? (
              <p className="dl5-harvest-empty">No events in this filter.</p>
            ) : (
              <ul className="anna-events">
                {filteredEvents.map(e => (
                  <li key={e.id}>
                    <div className="anna-event-head">
                      <b>
                        {profile(e.linkedin_url) ? (
                          <a href={profile(e.linkedin_url)} target="_blank" rel="noreferrer">{e.name}</a>
                        ) : (
                          e.name
                        )}
                      </b>
                      <span className={`dl5-stage-chip dl5-stage-${e.error ? 'warn' : e.last_reply_at || e.accepted_at ? 'live' : 'dim'}`}>
                        {e.status.replaceAll('_', ' ')}
                      </span>
                    </div>
                    {e.company && <p>{e.company}</p>}
                    <div className="anna-dates">
                      {e.invited_at && <span>Invited {at(e.invited_at)}</span>}
                      {e.accepted_at && <span>Accepted {at(e.accepted_at)}</span>}
                      {e.last_reply_at && <span>Replied {at(e.last_reply_at)}</span>}
                    </div>
                    {e.error && <p role="note">{e.error}</p>}
                    {e.last_reply_at && (
                      <a className="anna-reply" href={dHash('dms', null, { seat, thread: e.id })}>Open conversation</a>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </section>
  )
}
