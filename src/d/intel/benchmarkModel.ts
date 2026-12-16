export type Study = {
  id: string; publisher: string; topic: string; title: string; url: string; period: string
  sample: string; caveat: string; checked: string; headings: string[]; rows: string[][]
}
export type Summary = {
  dimension: string; label: string; first_day: string; last_day: string
  sent_n: number; accepted_n?: number; replied_n?: number; booked_n: number
}
export type BenchData = { studies: Study[]; history: Summary[]; dms?: Summary[] }
export type Filters = { find: string; topic: string; publisher: string }

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string')
export function isBenchData(d: unknown): d is BenchData {
  if (!d || typeof d !== 'object' || !('studies' in d) || !('history' in d)) return false
  const valid = (list: unknown, metric: 'replied_n'|'accepted_n') => Array.isArray(list) && list.every((r: Summary) => r &&
    strings([r.dimension, r.label, r.first_day, r.last_day]) &&
    [r.sent_n, r[metric], r.booked_n].every(x => typeof x === 'number' && Number.isInteger(x) && x >= 0))
  return valid(d.history, 'accepted_n') && (!('dms' in d) || valid(d.dms, 'replied_n')) &&
    Array.isArray(d.studies) && d.studies.every((s: Study) => s &&
      strings([s.id, s.publisher, s.topic, s.title, s.period, s.sample, s.caveat, s.checked, s.url]) &&
      /^https:\/\/[^/]+\//.test(s.url) && strings(s.headings) && s.headings.length > 1 &&
      Array.isArray(s.rows) && s.rows.every(r => strings(r) && r.length === s.headings.length))
}

export function matches(studies: Study[], filters: Filters) {
  const tokens = filters.find.toLowerCase().trim().split(/\s+/)
  return studies.filter(s => {
    if ((filters.topic && filters.topic !== s.topic) || (filters.publisher && filters.publisher !== s.publisher)) return false
    const text = [s.title, s.topic, s.publisher, s.period, s.sample, ...s.headings, ...s.rows.flat()].join(' ').toLowerCase()
    return tokens.every(t => text.includes(t))
  })
}

export function csv(studies: Study[]) {
  // Long form keeps heterogeneous tables in one spreadsheet with explicit denominators and evidence.
  const rows = [['Publisher','Topic','Table','Period','Sample','Group','Segment','Metric','Value','Caveat','Source','Checked']]
  for (const s of studies) for (const [label, ...cells] of s.rows) cells.forEach((value,i) =>
    rows.push([s.publisher,s.topic,s.title,s.period,s.sample,s.headings[0],label,s.headings[i+1],value,s.caveat,s.url,s.checked]))
  return rows.map(row => row.map(cell => {
    const safe = /^\s*[=+@-]/.test(cell) ? "'" + cell : cell
    return '"' + safe.replaceAll('"','""') + '"'
  }).join(',')).join('\r\n')
}
