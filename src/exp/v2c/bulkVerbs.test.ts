/// <reference types="node" />
import { describe, expect, it } from 'vitest'
import { bulkVerbsFor } from './BulkBar'
import { rangeIds } from './commandStore'
import type { RowCap, SelectedRow } from './commandStore'

const row = (id: string, caps: RowCap[], kind: SelectedRow['kind'] = 'draft'): SelectedRow =>
  ({ id, kind, label: id, caps })

// E3 · WHICH VERBS A MIXED SELECTION ALLOWS. Rule 2 of the bar — an action runs
// on every selected row or none — used to be true in three places and testable
// in none of them.
describe('bulkVerbsFor', () => {
  it('offers nothing for an empty selection', () => {
    expect(bulkVerbsFor([])).toEqual([])
  })

  it('offers only what a row actually wrote onto itself', () => {
    const verbs = bulkVerbsFor([row('a', ['discard'])])
    expect(verbs.map(v => v.cap)).toEqual(['discard'])
    expect(verbs[0].enabled).toBe(true)
    expect(verbs[0].reason).toBe(null)
  })

  it('refuses a verb only SOME of the selection can take, and says the numbers', () => {
    const verbs = bulkVerbsFor([row('a', ['approve', 'delete']), row('b', ['delete'])])
    const approve = verbs.find(v => v.cap === 'approve')!
    expect(approve.enabled).toBe(false)
    expect(approve.have).toBe(1)
    expect(approve.total).toBe(2)
    expect(approve.reason).toContain('1 of the 2')
    expect(approve.reason).toContain('every selected row or none')
    // The one they share stays live.
    expect(verbs.find(v => v.cap === 'delete')!.enabled).toBe(true)
  })

  it('never invents a verb no selected row carries', () => {
    const verbs = bulkVerbsFor([row('a', []), row('b', [])])
    expect(verbs).toEqual([])
  })

  it('walks CAP_ORDER, so the bar cannot draw two selections in two orders', () => {
    const verbs = bulkVerbsFor([row('a', ['delete', 'approve', 'skip'])])
    expect(verbs.map(v => v.cap)).toEqual(['approve', 'skip', 'delete'])
  })
})

/* THE RULE THAT DECIDES E3: a conversation selection may discard, never send or approve. */
describe('a conversation selection can never reach approve or send', () => {
  it('a conversation selection offers discard and nothing else, however it is mixed', () => {
    const pending = row('m1', ['discard'], 'thread')
    const plain = row('m2', [], 'thread')
    for (const sel of [[pending], [plain], [pending, plain], [plain, pending, pending]]) {
      const caps = bulkVerbsFor(sel).map(v => v.cap)
      expect(caps.every(c => c === 'discard')).toBe(true)
      expect(caps).not.toContain('approve')
      expect(caps).not.toContain('promote')
    }
  })

  it('a mixed conversation selection cannot RUN the one verb it shows', () => {
    // Two rows, one of which has no capability: the discard is drawn refused
    // rather than applied to the subset. A bulk action that silently skips rows
    // is how an operator learns to distrust the count.
    const verbs = bulkVerbsFor([row('m1', ['discard'], 'thread'), row('m2', [], 'thread')])
    expect(verbs.find(v => v.cap === 'discard')!.enabled).toBe(false)
  })
})
