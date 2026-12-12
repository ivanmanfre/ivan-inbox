// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CardRow } from './CardRow'
import { dayLabel } from './deskModel'
import { kindLabel } from './model'
import { afterPassDesk, dayOneDesk, libraryDropped, libraryKept } from './fixtures'
import type { IntelRow } from './types'

afterEach(() => cleanup())

const find = (rows: IntelRow[], test: (r: IntelRow) => boolean): IntelRow => {
  const r = rows.find(test)
  if (!r) throw new Error('row not in the fixture')
  return r
}
function draw(row: IntelRow, more: { focused?: boolean; showDate?: boolean } = {}) {
  const onOpen = vi.fn()
  const view = render(<ul><CardRow row={row} onOpen={onOpen} {...more} /></ul>)
  const li = view.container.querySelector('li') as HTMLLIElement
  return { onOpen, li, ...view }
}

describe('CardRow', () => {
  it('is one button named by the title, and a click opens the card by id', () => {
    const row = dayOneDesk.rows[0]
    const { onOpen, li } = draw(row)
    expect(li.getAttribute('data-id')).toBe(row.id)
    expect(screen.getAllByRole('button')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Card about cold notes' }))
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onOpen).toHaveBeenCalledWith(row.id)
  })

  it('shows the status, the row line and the meta line', () => {
    const { li } = draw(dayOneDesk.rows[0])
    expect(li.querySelector('.itr-chip')?.textContent).toBe('Not checked')
    expect(li.querySelector('.itr-title')?.textContent).toBe('Card about cold notes')
    expect(li.querySelector('.itr-line')?.textContent).toBe('A walk through cold notes with the numbers shown on screen.')
    expect(li.querySelector('.itr-meta')?.textContent).toBe('Sales process · Channel Two · YouTube · 1 note')
  })

  it('carries the tone class of its status', () => {
    const tone = (r: IntelRow) => draw(r).li.className
    expect(tone(dayOneDesk.rows[0])).toContain('itr-row is-none')
    expect(tone(find(dayOneDesk.rows, r => r.eff_status === 'built'))).toContain('is-good')
    expect(tone(find(dayOneDesk.rows, r => r.eff_status === 'test'))).toContain('is-wait')
    expect(tone(afterPassDesk.rows[0])).toContain('is-act')
    expect(tone(find(afterPassDesk.rows, r => r.eff_status === 'line'))).toContain('is-line')
    expect(tone(find(libraryKept.rows, r => r.eff_status === 'proposed'))).toContain('is-quiet')
    expect(tone(libraryDropped.rows[0])).toContain('is-none')
  })

  it('a built check recovered from notes reads Built (from notes)', () => {
    const { li } = draw(find(dayOneDesk.rows, r => r.eff_status === 'built'))
    expect(li.querySelector('.itr-chip')?.textContent).toBe('Built (from notes)')
    expect(li.querySelector('.itr-line')?.textContent).toBe('Shipped in the reply router.')
  })

  it('a youtube row has a lazy thumbnail from i.ytimg.com with its length', () => {
    const { li } = draw(dayOneDesk.rows[0])
    const img = li.querySelector('img') as HTMLImageElement
    expect(img.getAttribute('src')).toBe('https://i.ytimg.com/vi/fxvideo0001/mqdefault.jpg')
    expect(img.getAttribute('alt')).toBe('')
    expect(img.getAttribute('loading')).toBe('lazy')
    expect(li.querySelector('.itr-len')?.textContent).toBe('9 min')
    expect(li.className).toContain('itr-video')
  })

  it('a call card has no image and no link out', () => {
    const { li } = draw(find(dayOneDesk.rows, r => r.kind === 'kyle'))
    expect(li.querySelector('img')).toBeNull()
    expect(li.querySelector('a')).toBeNull()
    expect(li.innerHTML).not.toContain('dashboard-v2')
    expect(li.querySelector('.itr-meta')?.textContent).toBe(`Coaching call · ${kindLabel('kyle')}`)
  })

  it('has no href anywhere, whatever the row', () => {
    for (const r of [...dayOneDesk.rows, ...afterPassDesk.rows, ...libraryKept.rows, ...libraryDropped.rows]) {
      const { container } = draw(r)
      expect(container.querySelector('[href]')).toBeNull()
      expect(container.querySelector('input')).toBeNull()
      expect(container.querySelectorAll('button')).toHaveLength(1)
      cleanup()
    }
  })

  it('an unknown kind still renders', () => {
    const { li } = draw(find(libraryKept.rows, r => r.kind === 'newsletter'))
    expect(li.querySelector('.itr-meta')?.textContent).toContain('Letter Eight · newsletter')
  })

  it('shows the age of the check, or of the card when there is none', () => {
    const now = Date.now()
    const today: IntelRow = { ...dayOneDesk.rows[0], created_at: new Date(now).toISOString() }
    expect(draw(today).li.querySelector('.itr-age')?.textContent).toBe('today')
    cleanup()
    const built = find(dayOneDesk.rows, r => r.eff_status === 'built')
    const checked: IntelRow = { ...built, created_at: new Date(now - 40 * 86400000).toISOString(), check: { ...built.check!, checked_at: new Date(now - 3 * 86400000).toISOString() } }
    expect(draw(checked).li.querySelector('.itr-age')?.textContent).toBe('3 days ago')
  })

  it('showDate prints the day the card came in', () => {
    const older = find(dayOneDesk.rows, r => r.group === 'new' && r.stale)
    const { li } = draw(older, { showDate: true })
    expect(li.querySelector('.itr-age')?.textContent).toBe(dayLabel(older.created_at))
    expect(dayLabel(older.created_at)).toBe('10 Dec')
  })

  it('marks the focused row, a client check and a rule check', () => {
    expect(draw(dayOneDesk.rows[0], { focused: true }).li.className).toContain('itr-focus')
    cleanup()
    expect(draw(dayOneDesk.rows[0]).li.className).not.toContain('itr-focus')
    cleanup()
    expect(draw(find(afterPassDesk.rows, r => r.check?.owed_by === 'client')).li.querySelector('.itr-chip')?.textContent).toBe('Parked (client)')
    cleanup()
    const rule = find(libraryKept.rows, r => r.check?.confidence === 'rule')
    expect(draw(rule).li.querySelector('.itr-meta')?.textContent?.endsWith(' · not checked')).toBe(true)
  })

  it('shows no number, pick box, rank or who-acts word', () => {
    const { container } = draw(afterPassDesk.rows[0])
    const text = container.textContent ?? ''
    for (const word of ['best', 'you rule', 'your go', 'needs you', 'Useful', 'Noise', 'Mute', 'Done']) expect(text).not.toContain(word)
    expect(container.querySelector('[type="checkbox"]')).toBeNull()
  })
})
