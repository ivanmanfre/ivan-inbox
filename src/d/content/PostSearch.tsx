import { useMemo } from 'react'
import { LANES, LANE_NAME, titleOf, type Lane } from './model'
import type { ContentData } from './useContentData'
import { dHash } from '../route'
import './postSearch.css'

export type PostSearchState = { query: string; all: boolean; limit: number }

export function PostSearch({ data, lane, state, update, open }: {
  data: ContentData
  lane: Lane
  state: PostSearchState
  update: (next: PostSearchState) => void
  open: (id: string, lane: Lane, ids: string[]) => void
}) {
  const sources = state.all ? LANES : [lane]
  const failed = sources.filter(l => data.seats[l].error)
  const reading = sources.some(l => !data.seats[l].loadedAt && !data.seats[l].error)
  const count = sources.reduce((n, l) => n + data.seats[l].rows.length, 0)
  const term = state.query.trim().toLowerCase()
  const matches = useMemo(() => {
    if (!term) return []
    return (state.all ? LANES : [lane]).flatMap(l => data.seats[l].rows
      .filter(r => [r.title, r.topic, r.post_body].some(t => t?.toLowerCase().includes(term)))
      .map(row => ({ row, owner: l })))
  }, [term, state.all, lane, data.seats])
  return <section className="cn-search" aria-label="Search posts">
    <input type="search" aria-label="Search post text, titles and topics" placeholder="Post text, title or topic" value={state.query}
      onChange={e => update({ ...state, query: e.target.value, limit: 30 })} />
    <div role="group" aria-label="Search in">
      <button type="button" aria-pressed={!state.all} onClick={() => update({ ...state, all: false, limit: 30 })}>{LANE_NAME[lane]}</button>
      <button type="button" aria-pressed={state.all} onClick={() => update({ ...state, all: true, limit: 30 })}>All clients</button>
    </div>
    {failed.length > 0 && <p role="alert">Couldn’t refresh {failed.map(l => LANE_NAME[l]).join(', ')}. Results may be incomplete. <button type="button" onClick={data.refreshAll}>Retry</button></p>}
    <small role="status">{reading ? 'Reading posts…' : `${term ? `${matches.length} matches in ` : ''}${count} loaded posts`}</small>
    {matches.slice(0, state.limit).map(({ row, owner }) =>
      <button type="button" key={row.id} onClick={() => open(row.id, owner, matches.map(m => m.row.id))}>
        <small>{LANE_NAME[owner]} · {row.status.replaceAll('_', ' ')}</small>{titleOf(row)}
      </button>)}
    {matches.length > state.limit && <button type="button" onClick={() => update({ ...state, limit: state.limit + 30 })}>Show more</button>}
    <a href={dHash('content', 'now', { lane, view: 'posts' })}>All posts and filters →</a>
  </section>
}
