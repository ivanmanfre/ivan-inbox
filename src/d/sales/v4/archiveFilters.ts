import { useRef, useState } from 'react'
import type { CallRow } from '../../../lib/transcripts'
import { clientRecorder, type ArchiveTab } from '../archive'
import { inCallWeek, otherPerson } from './model'

// Keep search in memory while the phone switches between the list and a transcript.
export function useArchiveFilters() {
  const [query, setQuery] = useState('')
  const [pickedWeek, setPickedWeek] = useState<string | null>(null)
  const [more, setMore] = useState(false)
  const segment = useRef<ArchiveTab | null>(null)
  return { query, setQuery, pickedWeek, setPickedWeek, more, setMore, segment }
}

// The transcript navigator and the visible list always use the same recordings.
export function filterRecordings(queue: CallRow[], query: string, pickedWeek: string | null) {
  const q = query.trim().toLowerCase()
  return queue.filter(c => {
    if (pickedWeek && !inCallWeek(c.date, pickedWeek)) return false
    if (!q) return true
    const hay = `${otherPerson(c)} ${c.title ?? ''} ${c.summary ?? ''} ${c.brief?.next_step ?? ''} ${clientRecorder(c) ?? ''}`.toLowerCase()
    return hay.includes(q)
  })
}
