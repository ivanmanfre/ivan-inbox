// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderInFrame } from '../test-utils'
import { COPY_HEAD, COPY_TAIL } from './deskModel'
import DeskView from './DeskView'
import { afterPassDesk, dayOneDesk, emptyDesk } from './fixtures'
import type { DeskSnap } from './types'

// The frame providers import the client; the Desk itself reads nothing.
vi.mock('../../lib/supabase', () => ({ supabase: {} }))

// The Desk on the one invented fixture pack (fixtures.ts). Every card text here comes from that pack.

function desk(snap: DeskSnap, more: { layout?: 'desktop' | 'phone'; openId?: string | null } = {}) {
  const onOpen = vi.fn()
  const onCopy = vi.fn()
  const layout = more.layout ?? 'desktop'
  const r = renderInFrame(<DeskView layout={layout} snap={snap} openId={more.openId ?? null} onOpen={onOpen} onCopy={onCopy} />, { layout, hash: '#exp/d/intel' })
  return { ...r, onOpen, onCopy }
}

const heads = (c: HTMLElement) => [...c.querySelectorAll('.itd-h h2')].map(h => h.textContent)
const folds = (c: HTMLElement) => [...c.querySelectorAll('.itd-foldk span')].map(b => b.textContent)
const chips = (c: Element) => [...c.querySelectorAll('.itr-chip')].map(x => x.textContent)

afterEach(() => cleanup())

describe('Desk on the day-one fixture (T2)', () => {
  it('draws New first, then From the last pass, and no group for Ivan or for lines', () => {
    const { container } = desk(dayOneDesk)
    expect(heads(container)).toEqual(['New since the pass of 11 Dec', 'From the last pass'])
    expect(container.textContent).not.toContain('Waiting on you')
    expect(container.textContent).not.toContain('Lines to hand off')
    expect(container.querySelector('.itd-g-new .itd-h i')!.textContent).toBe('8')
    expect(container.querySelector('.itd-g-new .itd-h p')!.textContent).toBe('The feed kept these. Nobody has checked them yet.')
    expect(container.querySelector('.itd-g-last .itd-h p')!.textContent).toBe('11 Dec: 12 cards checked.')
  })

  it('shows the 8 new cards newest first, video rows with a thumbnail', () => {
    const { container } = desk(dayOneDesk)
    const rows = [...container.querySelectorAll('.itd-g-new > .itd-rows > .itr-row')]
    expect(rows.map(r => r.getAttribute('data-id'))).toEqual(dayOneDesk.rows.slice(0, 8).map(r => r.id))
    expect(chips(container.querySelector('.itd-g-new > .itd-rows')!)).toEqual(Array(8).fill('Not checked'))
    const thumbs = [...container.querySelectorAll<HTMLImageElement>('.itd-g-new > .itd-rows img')]
    expect(thumbs).toHaveLength(5)
    for (const t of thumbs) expect(t.src).toContain('i.ytimg.com')
  })

  it('folds: the three fold lines read their counts and start shut', () => {
    const { container } = desk(dayOneDesk)
    expect(folds(container)).toEqual(['12 older, never checked', 'Claude owes 8', 'Checked and closed this week: 9.'])
    for (const b of container.querySelectorAll('.itd-foldk')) expect(b.getAttribute('aria-expanded')).toBe('false')
    // Shut folds draw no row: only the 8 new and the 4 of the last pass are on screen.
    expect(container.querySelectorAll('.itr-row')).toHaveLength(12)
  })

  it('the older fold opens to 12 rows that show their date, not an age', () => {
    const { container } = desk(dayOneDesk)
    fireEvent.click(screen.getByRole('button', { name: /12 older, never checked/ }))
    const rows = [...container.querySelectorAll('.itd-g-new .itd-foldb .itr-row')]
    expect(rows).toHaveLength(12)
    for (const r of rows) expect(r.querySelector('.itr-age')!.textContent).toMatch(/^\d{1,2} [A-Z][a-z]{2}$/)
  })

  it('the owed fold shows its stale count once open, and the stale rows only after a second tap', () => {
    const { container } = desk(dayOneDesk)
    fireEvent.click(screen.getByRole('button', { name: /Claude owes 8/ }))
    expect(screen.getByRole('button', { name: /3 older than 14 days/ })).toBeTruthy()
    const owed = container.querySelectorAll('.itd-fold')[1]
    expect(owed.querySelectorAll('.itr-row')).toHaveLength(4)
    fireEvent.click(screen.getByRole('button', { name: /3 older than 14 days/ }))
    expect(owed.querySelectorAll('.itr-row')).toHaveLength(7)
  })

  it('the two built rows of the last pass are on screen with no tap and read "Built (from notes)"', () => {
    const { container } = desk(dayOneDesk)
    const last = container.querySelector('.itd-g-last')!
    expect(last.querySelectorAll('.itr-row')).toHaveLength(4)
    expect(chips(last)).toEqual(['Built (from notes)', 'Built (from notes)', 'Tested, no', 'Test owed'])
    expect(last.textContent).toContain('Shipped in the reply router.')
  })

  it('has no vote, pick or write control: nothing is named Useful, Noise, Mute or Done (T7)', () => {
    const { container } = desk(dayOneDesk)
    for (const b of [...container.querySelectorAll('.itd-foldk')]) fireEvent.click(b)
    fireEvent.click(screen.getByRole('button', { name: /3 older than 14 days/ }))
    expect(container.querySelectorAll('.itr-row')).toHaveLength(dayOneDesk.rows.length)
    const names = [...container.querySelectorAll('button, a, input, [role]')].map(el => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim())
    for (const n of names) expect(n).not.toMatch(/^(Useful|Noise|Mute|Done|Useful after all)$/i)
    expect(container.querySelector('input')).toBeNull()
    expect(container.querySelector('a')).toBeNull()
    for (const word of ['best', 'you rule', 'your go', 'needs you']) expect(container.textContent!.toLowerCase()).not.toContain(word)
  })
})

describe('Desk rows', () => {
  it('a row tap opens that card, and the open card is marked', () => {
    const id = dayOneDesk.rows[1].id
    const { container, onOpen } = desk(dayOneDesk, { openId: id })
    fireEvent.click(container.querySelector(`.itr-row[data-id="${id}"] button`)!)
    expect(onOpen).toHaveBeenCalledWith(id)
    expect([...container.querySelectorAll('.itr-focus')].map(r => r.getAttribute('data-id'))).toEqual([id])
  })
})

// The text of the first two day-one cards, written out. It must not drift: a Claude chat reads exactly this.
const FIXED = [
  'Intel cards for a pass. The numbers are for picking in chat. The id in brackets is the one to record.',
  '',
  '1. [aaaa0001] Card about cold notes',
  '   Channel Two \u00b7 YouTube \u00b7 https://www.youtube.com/watch?v=fxvideo0001',
  '   Not checked',
  '   New: A walk through cold notes with the numbers shown on screen.',
  '   Try: Replay last week through cold notes and read ten results by hand.',
  '2. [aaaa0002] Card about a reply sorting repo',
  '   Repo Three \u00b7 GitHub \u00b7 https://github.com/fixture-org/repo-0002',
  '   Not checked',
  '   New: They rebuilt a reply sorting repo three times and show what changed each time.',
  '   Try: Change one thing about a reply sorting repo on one seat for a week.',
  '',
  'Check each card against the live system (data, code, workflows), not from memory. Open the link when you need the source.',
  'Answer as one numbered list with these numbers: what they did, if we already do it, what our data shows.',
  'End the pass by recording it. Write one row per card into a JSON file:',
  '  [{"id": "<8-character id>", "status": "<status word>", "reason": "<what you found, in your own words>"}]',
  'then run:',
  '  ~/.claude/intel-feed/bin/intel-pass record <verdicts.json> --asked "<the words Ivan used>"',
  'The status words and the other keys are in ~/.claude/intel-feed/focus.md under "Card passes". A bare seen stamp is refused by the database.',
].join('\n')

describe('Copy for Claude (T6)', () => {
  it('copies two cards as one fixed text, numbered from 1, with source and link, and the instruction last', () => {
    const two: DeskSnap = { ...dayOneDesk, rows: dayOneDesk.rows.slice(0, 2) }
    const { onCopy } = desk(two)
    fireEvent.click(screen.getByRole('button', { name: 'Copy for Claude' }))
    expect(onCopy).toHaveBeenCalledTimes(1)
    const [text, said] = onCopy.mock.calls[0] as [string, string]
    expect(said).toBe('Copied 2 cards.')
    expect(text).toBe(FIXED)
    expect(text.startsWith(COPY_HEAD)).toBe(true)
    expect(text.endsWith(COPY_TAIL)).toBe(true)
    expect(text).not.toContain('Copy for Claude')
    expect(text).not.toContain('intel-pass open')
  })

  it('on day one: all 20 not-checked cards (8 new, then the 12 older with their date), then the one open row of the last pass', () => {
    const { onCopy } = desk(dayOneDesk)
    fireEvent.click(screen.getByRole('button', { name: 'Copy for Claude' }))
    const [text, said] = onCopy.mock.calls[0] as [string, string]
    expect(said).toBe('Copied 21 cards.')
    const heads = [...text.matchAll(/^(\d+)\. \[([0-9a-f]{8})\]/gm)]
    expect(heads.map(m => m[2])).toEqual([...dayOneDesk.rows.slice(0, 20), dayOneDesk.rows[23]].map(r => r.id8))
    expect(heads.map(m => Number(m[1]))).toEqual(Array.from({ length: 21 }, (_v, i) => i + 1))
    // The older cards are in the text with no fold opened, each marked with the day it came in.
    expect(text.match(/Not checked, older: in the feed since \d{1,2} [A-Z][a-z]{2}$/gm)).toHaveLength(12)
    // The call card has no link; every other not-checked card names a source.
    const call = dayOneDesk.rows.find(r => r.kind === 'kyle' && r.group === 'new')!
    const at = text.indexOf(`[${call.id8}]`)
    expect(text.slice(at, text.indexOf('\n7. ', at))).not.toMatch(/https?:/)
    expect(text.startsWith(COPY_HEAD)).toBe(true)
    expect(text.endsWith(COPY_TAIL)).toBe(true)
  })

  it('the toast counts one card as one card', () => {
    const one: DeskSnap = { ...dayOneDesk, rows: dayOneDesk.rows.slice(0, 1) }
    const { onCopy } = desk(one)
    fireEvent.click(screen.getByRole('button', { name: 'Copy for Claude' }))
    expect((onCopy.mock.calls[0] as [string, string])[1]).toBe('Copied 1 card.')
  })

  it('is off when there is nothing to copy', () => {
    desk(emptyDesk)
    expect((screen.getByRole('button', { name: 'Copy for Claude' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('No zero rows', () => {
  const zeroText = (c: HTMLElement) => [...c.querySelectorAll('.itd-foldk span, .itd-h h2, .itd-h i')].map(x => x.textContent ?? '')
  it('every open item over 14 days old: the fold counts them all and never reads "Claude owes 0"', () => {
    const allOld: DeskSnap = {
      ...dayOneDesk,
      counts: { ...dayOneDesk.counts, owed: 0, owed_stale: 3 },
      rows: dayOneDesk.rows.filter(r => r.group !== 'owed' || r.stale),
    }
    const { container } = desk(allOld)
    expect(folds(container)).toContain('Claude owes 3')
    expect(container.textContent).not.toMatch(/Claude owes 0/)
    fireEvent.click(screen.getByRole('button', { name: /Claude owes 3/ }))
    expect(screen.getByRole('button', { name: /3 older than 14 days/ })).toBeTruthy()
  })
  it('a stale item that names Ivan is counted in "Waiting on you", never 0', () => {
    const mine = { ...afterPassDesk.rows[0], stale: true }
    const s: DeskSnap = { ...afterPassDesk, counts: { ...afterPassDesk.counts, yours: 0, yours_stale: 1 }, rows: [mine, ...afterPassDesk.rows.slice(1)] }
    const { container } = desk(s)
    expect(container.querySelector('.itd-g-yours .itd-h i')!.textContent).toBe('1')
  })
  it('a group or fold with nothing in it is absent, and no count on the page is 0', () => {
    for (const snap of [emptyDesk, afterPassDesk, dayOneDesk, { ...dayOneDesk, counts: { ...dayOneDesk.counts, new: 0 }, rows: dayOneDesk.rows.filter(r => r.group !== 'new' || r.stale) }]) {
      cleanup()
      const { container } = desk(snap)
      for (const t of zeroText(container)) expect(t).not.toMatch(/(^|[^\d,.])0($|[^\d,.])/)
    }
    cleanup()
    const { container } = desk(emptyDesk)
    expect(folds(container)).toEqual([])
    expect(container.textContent).not.toContain('Waiting on you')
    expect(container.textContent).not.toContain('Claude owes')
    expect(container.textContent).not.toContain('Lines to hand off')
    expect(container.textContent).not.toContain('closed this week')
  })
  it('one card checked reads "1 card checked."', () => {
    const s: DeskSnap = { ...dayOneDesk, last_pass: { ...dayOneDesk.last_pass!, n_cards: 1 } }
    const { container } = desk(s)
    expect(container.querySelector('.itd-g-last .itd-h p')!.textContent).toBe('11 Dec: 1 card checked.')
  })
  it('the older not-checked cards show as a count with the fold shut, also when nothing newer came in', () => {
    const onlyOlder: DeskSnap = { ...dayOneDesk, counts: { ...dayOneDesk.counts, new: 0 }, rows: dayOneDesk.rows.filter(r => r.group !== 'new' || r.stale) }
    const { container } = desk(onlyOlder)
    expect(heads(container)[0]).toBe('New since the pass of 11 Dec')
    expect(folds(container)[0]).toBe('12 older, never checked')
    expect(container.querySelector('.itd-foldk')!.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('.itd-g-new .itd-h i')).toBeNull()
  })
  it('the closed fold says how many were built', () => {
    const { container } = desk(afterPassDesk)
    expect(folds(container).at(-1)).toBe('Checked and closed this week: 13.')
    const withBuilt: DeskSnap = { ...afterPassDesk, closed_by_status: { ...afterPassDesk.closed_by_status, built: 3 } }
    cleanup()
    expect(folds(desk(withBuilt).container).at(-1)).toBe('Checked and closed this week: 13. 3 built.')
  })
})

describe('Desk after a live pass, and with nothing at all', () => {
  it('Waiting on you leads only because a check names Ivan; the last pass comes before the empty New group', () => {
    const { container } = desk(afterPassDesk)
    expect(heads(container)).toEqual(['Waiting on you', 'From the last pass', 'New since the pass of 12 Dec', 'Lines to hand off'])
    const yours = container.querySelector('.itd-g-yours')!
    expect(yours.querySelector('.itd-h p')!.textContent).toBe('A check names you. Say it in chat.')
    expect(yours.querySelectorAll('.itr-row')).toHaveLength(afterPassDesk.rows.filter(r => r.group === 'yours').length)
    for (const r of afterPassDesk.rows.filter(x => x.group === 'yours')) expect(r.check?.owed_by).toBe('ivan')
    expect(container.querySelector('.itd-g-new .itd-none')!.textContent).toBe('No new cards since the last pass.')
  })

  it('an empty desk draws one group and its empty line, and nothing else', () => {
    const { container } = desk(emptyDesk)
    expect(heads(container)).toEqual(['New, not checked'])
    expect(container.querySelector('.itd-none')!.textContent).toBe('No new cards since the last pass.')
    expect(container.querySelectorAll('.itd-foldk')).toHaveLength(0)
    expect(container.querySelectorAll('.itr-row')).toHaveLength(0)
  })

  it('a pass that left nothing open says so', () => {
    const quiet: DeskSnap = { ...dayOneDesk, rows: dayOneDesk.rows.filter(r => r.group !== 'last'), counts: { ...dayOneDesk.counts, last: 0 } }
    const { container } = desk(quiet)
    expect(container.querySelector('.itd-g-last .itd-none')!.textContent).toBe('The last pass left nothing open and built nothing.')
  })

  it('phone draws the same groups', () => {
    const { container } = desk(dayOneDesk, { layout: 'phone' })
    expect(container.querySelector('.itd-phone')).not.toBeNull()
    expect(heads(container)).toEqual(['New since the pass of 11 Dec', 'From the last pass'])
  })
})

