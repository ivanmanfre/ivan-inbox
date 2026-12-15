import { CollectionWhy } from './CollectionWhy'
import { ProspectWhy } from '../../dms/ProspectWhy'
/* ==========================================================================
   src/d/lanes/v4/HarvestLogs.tsx — Live Harvesting Indicator + Collapsible
   Harvest Runs & Recently Collected Leads Panel.

   - HarvestPill: compact, live-spinning indicator for FleetMatrix headers,
     seat cards, and detail views. Shows an animated spinner while a harvest
     run/lease/actor is active, or a calm "Feeding live" indicator when leads
     are actively flowing in (e.g. Mattan / RISE on burst with 0 reserve).
   - HarvestLogs: collapsed by default (zero scroll bloat). Expanding lazy-
     loads `lanes_harvest_logs_v1(client)` and displays two crisp sub-tabs:
     1) Collected leads (name, LinkedIn link, title/company, ICP score,
        stage, anchor/source, relative time)
     2) Harvest runs (running spinner row at top, scanned/qualified/staged,
        cost USD, details, error if any).
   ========================================================================== */
import { useCallback, useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { supabase } from '../../../lib/supabase'
import type { HarvestClientKey, HarvestLiveStatus } from '../useLanesLive'
import { useLanesMotion } from './lanesMotion'

export type HarvestRunItem = {
  id: string
  kind: string
  started_at: string | null
  finished_at: string | null
  running: boolean
  ok: boolean | null
  usd: number | null
  scanned: number | null
  qualified: number | null
  staged: number | null
  detail: string | null
  error: string | null
}

export type CollectedLeadItem = {
  id: string
  name: string
  company: string | null
  title: string | null
  icp_score: number | null
  stage: string | null
  source: string | null
  anchor: string | null
  at: string | null
  connection_sent_at: string | null
  linkedin_url: string | null
}

export type HarvestLogsPayload = {
  client: string
  as_of?: string
  status?: HarvestLiveStatus | null
  runs: HarvestRunItem[]
  leads: CollectedLeadItem[]
}

export function relAgo(iso: string | null | undefined, now: number): string {
  if (!iso) return '—'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return '—'
  const sec = Math.max(0, Math.round((now - t) / 1000))
  if (sec < 45) return 'just now'
  if (sec < 3600) return `${Math.round(sec / 60)}m ago`
  const hrs = Math.round(sec / 3600)
  if (hrs < 48) return `${hrs}h ago`
  return `${Math.round(hrs / 24)}d ago`
}

export function elapsedShort(iso: string | null | undefined, now: number): string | null {
  if (!iso) return null
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return null
  const min = Math.max(0, Math.round((now - t) / 60_000))
  if (min < 1) return '<1m'
  if (min < 60) return `${min}m`
  return `${Math.floor(min / 60)}h ${min % 60}m`
}

function durationText(startIso: string | null, endIso: string | null, now: number): string {
  if (!startIso) return '—'
  const s = Date.parse(startIso)
  const e = endIso ? Date.parse(endIso) : now
  if (!Number.isFinite(s) || !Number.isFinite(e)) return '—'
  const sec = Math.max(1, Math.round((e - s) / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return rem > 0 && min < 10 ? `${min}m ${rem}s` : `${min}m`
}

function safeLinkedinUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined
  return /^https:\/\/(?:www\.)?linkedin\.com\/in\//i.test(url) ? url : undefined
}

function stageBadge(stage: string | null, connSentAt: string | null): { label: string; tone: 'live' | 'info' | 'warn' | 'dim' } {
  if (connSentAt || stage === 'connection_sent') return { label: 'Invited', tone: 'live' }
  if (stage === 'connected' || stage === 'dm_sent' || stage === 'replied') return { label: stage.replaceAll('_', ' '), tone: 'live' }
  if (stage === 'enriched') return { label: 'Ready', tone: 'info' }
  if (stage === 'ballot_hold') return { label: 'Holding', tone: 'warn' }
  return { label: (stage ?? 'collected').replaceAll('_', ' '), tone: 'dim' }
}

/** Animated compact live harvesting indicator pill for FleetMatrix & seat headers. */
export function HarvestPill({
  status,
  now,
  compact = false,
  pulseOn = true,
}: {
  status: HarvestLiveStatus | null | undefined
  now: number
  compact?: boolean
  pulseOn?: boolean
}) {
  if (!status) return null
  const elapsed = status.active ? elapsedShort(status.started_at, now) : null
  const q24 = status.qualified_24h ?? 0

  if (status.active) {
    const title = [
      status.active_label ?? 'Harvesting leads',
      elapsed ? `running ${elapsed}` : null,
      q24 > 0 ? `+${q24} qualified in 24h` : null,
      status.pending_queue ? `${status.pending_queue} pending` : null,
    ].filter(Boolean).join(' · ')

    return (
      <span className={`dl5-hpill dl5-hpill-active${compact ? ' dl5-hpill-compact' : ''}`} data-harvest-live="active" title={title}>
        <span className={`dl5-hspin${pulseOn ? '' : ' dl5-hspin-still'}`} aria-hidden="true" />
        <b>{status.burst ? 'Burst harvesting' : 'Harvesting'}</b>
        {elapsed && !compact && <small>{elapsed}</small>}
        {!compact && q24 > 0 && <small className="dl5-hpill-sep">+{q24} / 24h</small>}
      </span>
    )
  }

  if (status.feeding || status.burst) {
    const title = [
      status.burst ? 'Burst catch-up active' : 'Pipeline actively feeding',
      q24 > 0 ? `+${q24} qualified in 24h` : null,
      status.last_lead_at ? `last lead ${relAgo(status.last_lead_at, now)}` : null,
    ].filter(Boolean).join(' · ')

    return (
      <span className={`dl5-hpill dl5-hpill-feed${compact ? ' dl5-hpill-compact' : ''}`} data-harvest-live="feeding" title={title}>
        <i className={`dl5-dot dl5-dot-feed${pulseOn ? ' dl5-dot-pulse' : ''}`} />
        <span>{status.burst ? 'Burst · feeding' : 'Feeding live'}</span>
        {!compact && q24 > 0 && <small>+{q24} / 24h</small>}
      </span>
    )
  }

  if (!compact && (status.last_run_at || q24 > 0)) {
    return (
      <span className="dl5-hpill dl5-hpill-idle" data-harvest-live="idle" title={`Last harvest ${relAgo(status.last_run_at, now)}`}>
        <span>+{q24} qual / 24h</span>
      </span>
    )
  }

  return null
}

/** Collapsible panel showing recent harvest runs & collected leads for a client lane. */
export function HarvestLogs({
  client,
  status,
  now,
  title = 'Harvesting & collected leads',
  note,
  defaultOpen = false,
}: {
  client: HarvestClientKey
  status?: HarvestLiveStatus | null
  now: number
  title?: string
  note?: string
  defaultOpen?: boolean
}) {
  const motionEngine = useLanesMotion()
  const [open, setOpen] = useState(defaultOpen)
  const [tab, setTab] = useState<'leads' | 'runs'>('leads')
  const [loaded, setPayload] = useState<HarvestLogsPayload | null>(null)
  const payload = loaded?.client === client ? loaded : null
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setErr(null)
    try {
      const { data, error } = await supabase.rpc('lanes_harvest_logs_v1', { p_client: client, p_limit: 14 })
      if (error) {
        setErr(error.message || 'Could not load harvest logs')
      } else if (data && typeof data === 'object') {
        const d = data as Partial<HarvestLogsPayload>
        if (d.client != null && d.client !== client) throw new Error("Harvest logs returned a different account")
        setPayload({
          client: String(d.client ?? client),
          as_of: d.as_of,
          status: d.status ?? status ?? null,
          runs: Array.isArray(d.runs) ? d.runs : [],
          leads: Array.isArray(d.leads) ? d.leads : [],
        })
      } else setErr("Harvest logs are unavailable")
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not load harvest logs')
    } finally {
      setLoading(false)
    }
  }, [client, status])

  // Reset cached payload when switching clients.
  useEffect(() => {
    setPayload(null)
    setErr(null)
    setOpen(defaultOpen)
  }, [client, defaultOpen])

  // Lazy-fetch when opened for the first time.
  useEffect(() => {
    if (open && !payload && !loading && !err) {
      void load()
    }
  }, [open, payload, loading, err, load])

  // While open AND actively harvesting, silently refresh every 20s so new runs/leads stream in.
  const effectiveStatus = payload?.status ?? status ?? null
  useEffect(() => {
    if (!open || !effectiveStatus?.active) return
    const timer = window.setInterval(() => { void load() }, 20_000)
    return () => window.clearInterval(timer)
  }, [open, effectiveStatus?.active, load])

  const runs = payload?.runs ?? []
  const leads = payload?.leads ?? []
  const activeNow = Boolean(effectiveStatus?.active)
  const elapsed = activeNow ? elapsedShort(effectiveStatus?.started_at, now) : null
  const q24 = effectiveStatus?.qualified_24h ?? 0

  const summaryBits = [
    activeNow
      ? `${effectiveStatus?.active_label ?? 'Harvesting now'}${elapsed ? ` (${elapsed})` : ''}`
      : effectiveStatus?.feeding
        ? 'Actively feeding'
        : effectiveStatus?.last_run_at
          ? `Last run ${relAgo(effectiveStatus.last_run_at, now)}`
          : 'Idle',
    q24 > 0 ? `+${q24} qualified (24h)` : null,
    effectiveStatus?.last_lead_at ? `last lead ${relAgo(effectiveStatus.last_lead_at, now)}` : null,
    effectiveStatus?.pending_queue && effectiveStatus.pending_queue > 0 ? `${effectiveStatus.pending_queue} pending` : null,
  ].filter(Boolean).join(' · ')

  return (
    <section className={`dl4-panel dl5-harvest-box${activeNow ? ' dl5-harvest-box-active' : ''}`} data-harvest-logs={client} aria-label={title}>
      <button
        type="button"
        className="dl5-harvest-toggle"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        <div className="dl5-harvest-toggle-left">
          {activeNow ? (
            <span className={`dl5-hspin${motionEngine.pulseOn ? '' : ' dl5-hspin-still'}`} aria-hidden="true" />
          ) : (
            <i className={`dl5-dot ${effectiveStatus?.feeding ? 'dl5-dot-feed' : 'dl5-dot-dim'}${effectiveStatus?.feeding && motionEngine.pulseOn ? ' dl5-dot-pulse' : ''}`} />
          )}
          <div className="dl5-harvest-toggle-text">
            <b>
              {title}
              {effectiveStatus?.burst && <span className="dl5-micro-tag dl5-tag-burst">Burst</span>}
            </b>
            <small>{summaryBits || 'Click to inspect recent harvest runs & collected leads'}</small>
          </div>
        </div>
        <span className="dl5-harvest-toggle-right">
          <span>{open ? 'Hide logs' : 'View logs'}</span>
          <i className={`dl5-chev${open ? ' dl5-chev-open' : ''}`} aria-hidden="true">›</i>
        </span>
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            className="dl5-harvest-body"
            initial={motionEngine.effective === 'off' ? false : { opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={motionEngine.effective === 'off' ? undefined : { opacity: 0, height: 0 }}
            transition={motionEngine.fade}
            style={{ overflow: 'hidden' }}
          >
            <div className="dl5-harvest-inner">
              {note && <p className="dl5-harvest-note">{note}</p>}

              <div className="dl5-harvest-bar">
                <div className="dl5-harvest-tabs" role="tablist" aria-label="Harvest log views">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'leads'}
                    className={`dl5-htab${tab === 'leads' ? ' dl5-htab-on' : ''}`}
                    onClick={() => setTab('leads')}
                  >
                    Collected leads {payload ? <span>{leads.length}</span> : null}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'runs'}
                    className={`dl5-htab${tab === 'runs' ? ' dl5-htab-on' : ''}`}
                    onClick={() => setTab('runs')}
                  >
                    Harvest runs {payload ? <span>{runs.length}</span> : null}
                  </button>
                </div>
                <button
                  type="button"
                  className="dl5-harvest-reload"
                  onClick={() => { void load() }}
                  disabled={loading}
                >
                  {loading ? 'Syncing…' : 'Refresh logs'}
                </button>
              </div>

              {err && (
                <div className="dl5-harvest-err" role="alert">
                  <span>{err}</span>
                  <button type="button" onClick={() => { void load() }}>Retry</button>
                </div>
              )}

              {loading && !payload && (
                <div className="dl5-harvest-loading" role="status">
                  <span className="dl5-hspin" aria-hidden="true" />
                  <span>Loading live harvest runs and collected leads…</span>
                </div>
              )}

              {payload && tab === 'leads' && (
                leads.length === 0 ? (
                  <p className="dl5-harvest-empty">No qualified leads collected in the last 72 hours.</p>
                ) : (
                  <><CollectionWhy leads={leads} at={payload.as_of} />
                  <ul className="dl5-leads-list" aria-label="Recently collected leads">
                    {leads.map(l => {
                      const url = safeLinkedinUrl(l.linkedin_url)
                      const st = stageBadge(l.stage, l.connection_sent_at)
                      return (
                        <li key={l.id} className="dl5-lead-row">
                          <div className="dl5-lead-main">
                            <div className="dl5-lead-top">
                              {url ? (
                                <a href={url} target="_blank" rel="noreferrer" className="dl5-lead-name">{l.name}</a>
                              ) : (
                                <b className="dl5-lead-name">{l.name}</b>
                              )}
                              {l.icp_score != null && <span className="dl5-icp-chip">ICP {l.icp_score}</span>}
                              <span className={`dl5-stage-chip dl5-stage-${st.tone}`}>{st.label}</span>
                            </div>
                            {(l.title || l.company) && (
                              <p className="dl5-lead-sub">
                                {[l.title, l.company ? `@ ${l.company}` : null].filter(Boolean).join(' ')}
                              </p>
                            )}
                            <ProspectWhy id={l.id} client={client} score={l.icp_score} signal={l.anchor ? 'Collected via ' + l.anchor : null} />
                          </div>
                          <div className="dl5-lead-meta">
                            {l.anchor && <span className="dl5-anchor-chip" title={`Source anchor: ${l.anchor}`}>via {l.anchor}</span>}
                            <small>{relAgo(l.at, now)}</small>
                          </div>
                        </li>
                      )
                    })}
                  </ul></>
                )
              )}

              {payload && tab === 'runs' && (
                runs.length === 0 ? (
                  <p className="dl5-harvest-empty">No recent harvest runs recorded.</p>
                ) : (
                  <ul className="dl5-runs-list" aria-label="Recent harvest runs">
                    {runs.map(r => (
                      <li key={r.id} className={`dl5-run-row${r.running ? ' dl5-run-running' : ''}`}>
                        <div className="dl5-run-main">
                          <div className="dl5-run-top">
                            {r.running ? (
                              <span className={`dl5-hspin${motionEngine.pulseOn ? '' : ' dl5-hspin-still'}`} aria-hidden="true" />
                            ) : (
                              <i className={`dl5-dot ${r.ok === false ? 'dl5-dot-urgent' : 'dl5-dot-live'}`} />
                            )}
                            <b>{r.kind}</b>
                            {r.running && <span className="dl5-stage-chip dl5-stage-info">Running · {durationText(r.started_at, null, now)}</span>}
                            {!r.running && r.ok === false && <span className="dl5-stage-chip dl5-stage-warn">Error</span>}
                          </div>
                          <p className="dl5-run-detail">
                            {[
                              r.scanned != null ? `${r.scanned} scanned` : null,
                              r.qualified != null ? `${r.qualified} qualified` : null,
                              r.detail,
                            ].filter(Boolean).join(' · ') || 'Completed'}
                          </p>
                          {r.error && <p className="dl5-run-err">{r.error}</p>}
                        </div>
                        <div className="dl5-run-meta">
                          {r.usd != null && r.usd > 0 && <span className="dl5-run-usd">${r.usd.toFixed(2)}</span>}
                          <small>{r.running ? `started ${relAgo(r.started_at, now)}` : `${relAgo(r.finished_at ?? r.started_at, now)} · ${durationText(r.started_at, r.finished_at, now)}`}</small>
                        </div>
                      </li>
                    ))}
                  </ul>
                )
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  )
}
