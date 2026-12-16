import { useEffect, useMemo, useState, type RefObject } from 'react'
import { supabase } from '../../lib/supabase'
import { Skeleton } from '../ui/states'
import { withTimeout } from '../ui/timeout'
import { csv, isBenchData, matches, type BenchData, type Study, type Summary, type Filters } from './benchmarkModel'
import './benchmarks.css'

const count = (n: number) => n.toLocaleString('en-US')
const rate = (n: number, base: number) => base ? (100 * n / base).toFixed(2) + '%' : 'N/A'
const empty = { find: '', topic: '', publisher: '' }

function Table({ headings, rows }: Pick<Study,'headings'|'rows'>) {
  return <div className="ib-scroll" tabIndex={0} role="region" aria-label="Results table">
    <table><thead><tr>{headings.map((h,i) => <th key={i} scope="col">{h}</th>)}</tr></thead>
      <tbody>{rows.map(([label, ...cells], i) => <tr key={i}>
        <th scope="row">{label}</th>{cells.map((v,j) => <td key={j}>{v}</td>)}
      </tr>)}</tbody>
    </table>
  </div>
}

function History({ history, dm = false }: { history: Summary[]; dm?: boolean }) {
  const outcome = (r: Summary) => (dm ? r.replied_n : r.accepted_n) ?? 0
  const label = dm ? 'replied' : 'accepted'
  const unit = dm ? 'DM' : 'invite'
  const [dimension, setDimension] = useState('Month')
  const total = history.find(r => r.dimension === 'Overall')
  if (!total) return null
  const rows = history.filter(r => r.dimension === dimension).map(r =>
    [r.label, count(r.sent_n), count(outcome(r)), rate(outcome(r),r.sent_n), count(r.booked_n), rate(r.booked_n,r.sent_n)])
  return <details className="ib-history">
    <summary><span><strong>{dm ? 'Our first LinkedIn DMs' : 'Our LinkedIn invitations'}</strong><small>{total.first_day} to {total.last_day} · 30 days per {unit}</small></span>
      <span className="ib-stats">{[
        [count(total.sent_n),'sent'],[rate(outcome(total),total.sent_n),label],[rate(total.booked_n,total.sent_n),'booked'],
      ].map(([value,label]) => <span key={label}><b>{value}</b><small>{label}</small></span>)}</span>
    </summary>
    <p>{count(outcome(total))} {label} and {count(total.booked_n)} had a booking recorded within 30 days. Both rates use all {count(total.sent_n)} {unit}s. External studies can count later bookings.</p>
    {dm && <p>First outbound DM per prospect, excluding prior inbound conversations, reactions and InMail. Any reply within 30 days counts, including after a follow-up. Send hour refers to the first DM.</p>}
    <label>Group {unit}s by <select value={dimension} onChange={e => setDimension(e.target.value)}>
      {['Month','Weekday','Hour','Seat'].map(k => <option key={k}>{k}</option>)}
    </select></label>
    <Table headings={[dimension,'Sent',dm ? 'Replied' : 'Accepted',dm ? 'Reply rate' : 'Accept rate','Bookings','Booking rate']} rows={rows} />
    <p>Ivan, Anna and Leah where available. Times use Warsaw. Only {unit}s at least 30 days old qualify, so the first and last months may be partial. A recorded booking can come through another channel.</p>
  </details>
}

function download(studies: Study[]) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob(['\ufeff',csv(studies)], { type:'text/csv;charset=utf-8' }))
  a.download = 'intel-benchmarks.csv'
  document.body.append(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}

type Props = {
  initial: URLSearchParams
  patch: (p: Record<string,string|null>) => void
  searchRef: RefObject<HTMLInputElement|null>
}

export default function Benchmarks({ initial, patch, searchRef }: Props) {
  const [filters,setFilters] = useState<Filters>(() => ({
    find: initial.get('bq') || '', topic: initial.get('bt') || '', publisher: initial.get('bp') || '',
  }))
  const [data,setData] = useState<BenchData|null>(null)
  const [failed,setFailed] = useState(false)
  const [attempt,retry] = useState(0)
  const [limit,setLimit] = useState(20)
  useEffect(() => {
    let current = true
    async function read() {
      try {
        const res = await withTimeout(supabase.rpc('intel_benchmarks_v1'))
        if (!res.error && isBenchData(res.data)) {
          if (current) setData(res.data)
          return
        }
      } catch { /* The same retry handles timeouts and rejected requests. */ }
      if (current) setFailed(true)
    }
    void read()
    return () => { current = false }
  },[attempt])
  const result = useMemo(() => matches(data?.studies ?? [], filters),[data,filters])
  function filter(change: Partial<Filters>) {
    const next = { ...filters, ...change }
    setFilters(next)
    setLimit(20)
    patch({ bq: next.find, bt: next.topic, bp: next.publisher })
  }
  if (failed) return <div className="ib d-failed" role="alert">Benchmarks could not load.
    <button onClick={() => { setFailed(false); retry(n => n+1) }}>Try again</button></div>
  if (!data) return <Skeleton lines={8} label="Reading benchmarks" />
  const choices = (key: 'topic'|'publisher') => [...new Set(data.studies.map(s => s[key]))].sort()
  const active = filters.find || filters.topic || filters.publisher
  return <section className="ib" aria-label="Benchmarks">
    <History history={data.history} />
    {data.dms && <History history={data.dms} dm />}
    <div className="ib-top"><h2>Published benchmarks</h2>
      <button disabled={!result.length} onClick={() => download(result)}>Export CSV</button></div>
    <div className="ib-filters">
      <input type="search" ref={searchRef} aria-label="Search benchmarks" placeholder="Search industry, timing, bookings…" value={filters.find} onChange={e => filter({find:e.target.value})} />
      {(['topic','publisher'] as const).map(key => <select key={key} aria-label={key === 'topic' ? 'Topic' : 'Publisher'} value={filters[key]} onChange={e => filter({[key]:e.target.value})}>
        <option value="">{key === 'topic' ? 'All topics' : 'All publishers'}</option>
        {choices(key).map(x => <option key={x}>{x}</option>)}
      </select>)}
    </div>
    <div className="ib-count"><span role="status">{result.length} tables · {count(result.reduce((n,s) => n+s.rows.length,0))} rows · {new Set(result.map(s => s.url)).size} sources</span>
      {active && <button onClick={() => filter(empty)}>Clear filters</button>}</div>
    {!result.length && <p>{active ? 'No matching tables. Try a broader search.' : 'No published benchmarks yet.'}</p>}
    {result.slice(0,limit).map(s => <details key={s.id}>
      <summary><span><strong>{s.title}</strong><small>{s.publisher} · {s.period}</small></span><span className="ib-sample">{s.sample}</span></summary>
      <Table headings={s.headings} rows={s.rows} />
      <p>{s.caveat}</p>
      <div className="ib-source"><a href={s.url} target="_blank" rel="noopener noreferrer">Open {s.publisher} study ↗</a><small>Checked {s.checked}</small></div>
    </details>)}
    {limit < result.length && <button className="ib-more" onClick={() => setLimit(n => n+20)}>Show {Math.min(result.length-limit,20)} more tables</button>}
  </section>
}
