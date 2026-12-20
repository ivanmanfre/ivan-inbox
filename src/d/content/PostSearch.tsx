import { useMemo } from 'react'
import { LANES, LANE_NAME, titleOf, type Lane } from './model'
import type { ContentData } from './useContentData'
import { laneOfRow } from './weekModel'
import { dHash } from '../route'
import './postSearch.css'

export type PostSearchState = { query: string; all: boolean; limit: number }

export function PostSearch({ data, lane, day, state, update, open }: {
  data: ContentData
  lane: Lane
  day?: string
  state: PostSearchState
  update: (next: PostSearchState) => void
  open: (id: string, lane: Lane, queue: Map<string, Lane>) => void
}) {
  const sources = state.all ? LANES : [lane]
  const failed = sources.filter(l => data.seats[l].error)
  const reading = sources.some(l => !data.seats[l].loadedAt && !data.seats[l].error)
  const posts = useMemo(() => (state.all ? LANES : [lane]).flatMap(owner => data.seats[owner].rows
    .filter(r => r.client_id !== undefined && laneOfRow(r) === owner)
    .map(row => ({ row, owner }))), [state.all, lane, data.seats])
  const term = state.query.trim().toLowerCase()
  const matches = useMemo(() => term ? posts.filter(({ row }) =>
    [row.title, row.topic, row.post_body].some(t => t?.toLowerCase().includes(term))) : [], [term, posts])
  return <section className="cn-search" aria-label="Search posts">
    <input type="search" aria-label="Search post text, titles and topics" placeholder="Post text, title or topic" value={state.query}
      onChange={e => update({ ...state, query: e.target.value, limit: 30 })} />
    <div role="group" aria-label="Search in">
      <button type="button" aria-pressed={!state.all} onClick={() => update({ ...state, all: false, limit: 30 })}>{LANE_NAME[lane]}</button>
      <button type="button" aria-pressed={state.all} onClick={() => update({ ...state, all: true, limit: 30 })}>All clients</button>
    </div>
    {failed.length > 0 && <p role="alert">Couldn’t refresh {failed.map(l => LANE_NAME[l]).join(', ')}. Results may be incomplete. <button type="button" onClick={data.refreshAll}>Retry</button></p>}
    <small role="status">{reading ? 'Reading posts…' : `${term ? `${matches.length} matches in ` : ''}${posts.length} loaded posts`}</small>
    {matches.slice(0, state.limit).map(({ row, owner }) =>
      <button type="button" key={row.id} onClick={() => open(row.id, owner, new Map(matches.map(m => [m.row.id, m.owner])))}>
        <small>{LANE_NAME[owner]} · {row.status.replaceAll('_', ' ')}</small>{titleOf(row)}
      </button>)}
    {matches.length > state.limit && <button type="button" onClick={() => update({ ...state, limit: state.limit + 30 })}>Show more</button>}
    <a href={dHash('content', 'now', { lane, ...(day ? { day } : {}), view: 'posts' })}>All posts and filters →</a>
  </section>
}
