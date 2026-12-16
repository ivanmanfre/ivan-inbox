import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { csv, isBenchData, matches, type Study } from './benchmarkModel'

const studies: Study[] = JSON.parse(readFileSync('tools/benchmarks/2026-12-16.json','utf8'))
describe('Historical tables', () => {
  it('keeps the full release rectangular with distinct IDs and complete source links', () => {
    expect(isBenchData({history:[],studies})).toBe(true)
    expect(new Set(studies.map(s => s.id)).size).toBe(201)
    expect(studies.flatMap(s => s.rows)).toHaveLength(1231)
    expect(new Set(studies.map(s => s.url)).size).toBe(71)
    expect(new Set(studies.map(s => s.publisher)).size).toBe(14)
  })
  it('preserves the original booking denominator and does not mix competing cohorts', () => {
    const [funnel] = matches(studies,{publisher:'Reachium',topic:'Bookings',find:'invitation booked'})
    expect(funnel.rows.at(-1)).toEqual(['Booked','973','1.99% of accepted','0.54%'])
    expect(matches(studies,{publisher:'Abstrakt',topic:'Cold calling',find:'cyber education'}).length).toBeGreaterThan(0)
  })
  it('quotes CSV and keeps a text cell from becoming a formula', () => {
    const out = csv([{...studies[0],headings:['Group','Value'],rows:[['=x','Some "quotes"']]}])
    expect(out).toContain(`"'=x"`)
    expect(out).toContain('"Some ""quotes"""')
    expect(out).toContain(studies[0].url)
  })
})
