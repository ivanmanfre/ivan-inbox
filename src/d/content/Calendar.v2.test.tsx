// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { renderInFrame } from '../test-utils'
import { Calendar } from './Calendar'
import { byDay, seatItems } from './planModel'
import { ClientRpcError, clientRpcMessage, type ContentDraft } from '../../lib/content'
import { clearBoardState, setBoardState } from '../../lib/clientBoardState'
import { postTagsOf } from './calTags'
import { MISSED_DROP, plainWhy } from './calWhy'
import type { ContentData, SeatRead } from './useContentData'
import type { Lane } from './model'

// The 2026-10-15 calendar pass: a refused or missed drop says why, client posts carry "On board",
// every card and buffer tile shows its format and strategy, and a dated card can lose its date.

const writes = vi.hoisted(() => ({ unpublishPost: vi.fn(), setScheduleDateAt: vi.fn(), clearScheduleDate: vi.fn() }))
vi.mock('../../lib/content', async orig => ({ ...(await orig<typeof import('../../lib/content')>()), ...writes }))
vi.mock('../../lib/supabase', () => {
  const chain: Record<string, unknown> = {}
  for (const k of ['from', 'select', 'in', 'order', 'limit', 'eq']) chain[k] = () => chain
  chain.then = (f: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(f)
  return { supabase: chain }
})
const xcal = vi.hoisted(() => ({ fetchXCalendar: vi.fn(async () => [] as unknown[]) }))
vi.mock('../../lib/xReview', async orig => ({ ...(await orig<typeof import('../../lib/xReview')>()), ...xcal }))
vi.mock('../settings/reads', async orig => ({ ...(await orig<typeof import('../settings/reads')>()), fetchBoards: async () => [{ client_id: 'risedtc', slug: 'risedtc-com', token: 'tok' }] }))
beforeEach(() => { window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia })
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); localStorage.clear(); clearBoardState('risedtc') })

function pointer(target: Element | Window, type: string, x: number, y: number) {
  const event = new Event(type, { bubbles: true })
  Object.assign(event, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: x, clientY: y })
  fireEvent(target, event)
}

const NOW = Date.parse('2026-10-15T10:00:00Z')
const row = (id: string, extra: Partial<ContentDraft> = {}) => ({ id, client_id: null, status: 'review', type: 'text', title: id, post_body: `${id} hook line\nbody`, created_at: '2026-10-01T09:00:00Z', updated_at: '2026-10-01T09:00:00Z', scheduled_at: null, published_at: null, board_visible: false, image_urls: null, taxonomy: null, funnel_stage: null, ...extra } as ContentDraft)
const seat = (rows: ContentDraft[]): SeatRead => ({ rows, loading: false, error: null, loadedAt: '2026-10-15T10:00:00Z', refresh: vi.fn() })
function setup(rows: Partial<Record<Lane, ContentDraft[]>>) {
  const r = { ivan: [], risedtc: [], arch: [], swishdm: [], ...rows } as Record<Lane, ContentDraft[]>
  const data = { seats: { ivan: seat(r.ivan), risedtc: seat(r.risedtc), arch: seat(r.arch), swishdm: seat(r.swishdm) }, armed: null, armedFailed: false, verdict: null, blocks: null, queueRows: [], refreshAll: vi.fn(), failed: 0 } as unknown as ContentData
  const items = { ivan: byDay(seatItems(r.ivan, 'ivan', [], NOW)), risedtc: byDay(seatItems(r.risedtc, 'risedtc', null, NOW)), arch: byDay(seatItems(r.arch, 'arch', null, NOW)), swishdm: byDay(seatItems(r.swishdm, 'swishdm', null, NOW)) }
  return { data, items }
}
const props = { now: NOW, setPick: vi.fn(), onOpen: vi.fn(), onMove: vi.fn(), onArm: vi.fn(), onDay: vi.fn(), onChanged: vi.fn(), v2: true }

it('opens a linked calendar month on the requested client day', async () => {
  const { data, items } = setup({ risedtc: [] })
  renderInFrame(<Calendar {...props} data={data} items={items} phone pick="risedtc" linkedDay="2027-01-21" />)
  expect(await screen.findByText('January 2027')).toBeTruthy()
  expect(document.querySelector('[data-cal-day="2027-01-21"].sel')).toBeTruthy()
})

it('opens a tapped day with its actual date and client after following a different linked day', () => {
  const post = row('rise-post', { client_id: 'risedtc', status: 'scheduled', scheduled_at: '2026-10-20T14:00:00Z' })
  const { data, items } = setup({ risedtc: [post] })
  const onSelectedDay = vi.fn()
  renderInFrame(<Calendar {...props} data={data} items={items} phone pick="all" linkedDay="2026-10-19" onSelectedDay={onSelectedDay} />)
  fireEvent.click(document.querySelector('[data-cal-day="2026-10-20"]')!)
  expect(onSelectedDay).toHaveBeenLastCalledWith('all', '2026-10-20')
  fireEvent.click(document.querySelector('.cv2-day [data-verb="open"]')!)
  expect(props.onOpen).toHaveBeenCalledWith('rise-post', 'risedtc', '2026-10-20')
})

it('does not open a calendar entry returned under the wrong client', () => {
  const post = row('wrong-seat', { client_id: 'swishdm', status: 'scheduled', scheduled_at: '2026-10-20T14:00:00Z' })
  const { data, items } = setup({ risedtc: [post] })
  renderInFrame(<Calendar {...props} data={data} items={items} phone pick="risedtc" linkedDay="2026-10-20" />)
  fireEvent.click(document.querySelector('.cv2-day [data-verb="open"]')!)
  expect(props.onOpen).not.toHaveBeenCalled()
})

describe('drop refusals say why', () => {
  const mine = row('mine', { status: 'scheduled', scheduled_at: '2026-10-20T07:00:00Z' })
  const drag = (to: string | null) => {
    const { data, items } = setup({ ivan: [mine] })
    renderInFrame(<Calendar {...props} data={data} items={items} phone={false} pick="ivan" />)
    const card = document.querySelector('.cv2-mc[data-cal-id="mine"]')!
    const start = card.closest('[data-cal-day]')!
    const target = to ? document.querySelector(`.cal-day[data-cal-day="${to}"]`)! : document.querySelector('.cv2-cov')!
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn((x: number) => (x >= 200 ? target : start)) })
    pointer(card, 'pointerdown', 100, 100)
    pointer(window, 'pointermove', 110, 100)
    pointer(window, 'pointermove', 220, 100)
    pointer(window, 'pointerup', 220, 100)
    fireEvent.click(card) // the browser's click after a drag (the engine swallows it)
  }
  it('a refusal from the database shows in plain words, and the post stays where it was', async () => {
    writes.setScheduleDateAt.mockRejectedValue(new ClientRpcError('past_date', clientRpcMessage('past_date')))
    drag('2026-10-22')
    expect(await screen.findByText('Not moved to Thu 22 Oct.')).toBeTruthy()
    expect(screen.getByText(/That time has already passed\. Pick a later one\. Nothing changed\./)).toBeTruthy()
    expect(writes.setScheduleDateAt).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.cal-day[data-cal-day="2026-10-20"] [data-cal-id="mine"]')).toBeTruthy()
  })
  it('a dropped connection is said as such, never "TypeError: Failed to fetch"', async () => {
    writes.setScheduleDateAt.mockRejectedValue(new TypeError('Failed to fetch'))
    drag('2026-10-22')
    expect(await screen.findByText(/Couldn’t confirm the date/)).toBeTruthy()
    expect(screen.getByText(/Refresh the post and check its date/)).toBeTruthy()
    expect(props.onChanged).toHaveBeenCalled()
  })
  it('letting go where no day is says so instead of doing nothing', async () => {
    drag(null)
    expect(await screen.findByText(MISSED_DROP)).toBeTruthy()
    expect(writes.setScheduleDateAt).not.toHaveBeenCalled()
  })
})

describe('the On board tag and the post tags', () => {
  const onBoard = row('beach', { client_id: 'risedtc', status: 'review', board_visible: true, funnel_stage: 'trust', taxonomy: { pillar: 'case_study' } })
  const internal = row('cookie', { client_id: 'risedtc', status: 'review', board_visible: false, type: 'single_image', funnel_stage: 'reach' })
  const dated = row('supp', { client_id: 'risedtc', status: 'scheduled', board_visible: true, scheduled_at: '2026-10-16T14:00:00Z', type: 'carousel', funnel_stage: 'buyers', taxonomy: { pillar: 'teardown' } })
  it('a client post on the board says "On board" on its card and buffer tile; one that is not has no tag', () => {
    const { data, items } = setup({ risedtc: [onBoard, internal, dated] })
    renderInFrame(<Calendar {...props} data={data} items={items} phone={false} pick="risedtc" />)
    const card = document.querySelector<HTMLElement>('.cv2-mc[data-cal-id="supp"]')!
    expect(within(card).getByText('On board')).toBeTruthy()
    expect(within(card).getByText('Carousel')).toBeTruthy()
    expect(within(card).getByText('Buyers')).toBeTruthy()
    expect(within(card).getByText('Teardown')).toBeTruthy()
    const tile = document.querySelector<HTMLElement>('.cv2-tile[data-cal-id="beach"]')!
    expect(within(tile).getByText('On board')).toBeTruthy()
    expect(within(tile).getByText('Text')).toBeTruthy()
    expect(within(tile).getByTitle('Aim: Trust').textContent).toMatch(/Trust/)
    expect(within(tile).getByText('Case study')).toBeTruthy()
    const other = document.querySelector<HTMLElement>('.cv2-tile[data-cal-id="cookie"]')!
    expect(within(other).queryByText('On board')).toBeNull()
    expect(within(other).getByText('Image')).toBeTruthy()
  })
  it('a post the client took off his panel says so instead of On board; Ivan’s lane never has a board tag', () => {
    setBoardState('risedtc', [{ id: 'beach', approval: null, approval_at: null, veto: 'post_removed', veto_at: '2026-10-14T10:00:00Z', note: null, note_by: null, note_at: null }])
    expect(postTagsOf(onBoard, 'risedtc')).toMatchObject({ board: 'removed', boardWord: 'Removed by Mattan' })
    expect(postTagsOf(dated, 'risedtc')).toMatchObject({ board: 'on', boardWord: 'On board', format: 'Carousel', aim: 'Buyers', pillar: 'Teardown' })
    expect(postTagsOf({ ...dated, funnel_stage: 'reach', taxonomy: { pillar: 'reach' } } as typeof dated, 'risedtc')).toMatchObject({ aim: 'Reach', pillar: null })
    expect(postTagsOf(row('ivan-one', { board_visible: true }), 'ivan')?.board).toBeNull()
    // Another seat's post under the client's lane says whose it is; the lane's own posts carry no seat tag.
    expect(postTagsOf(row('second-seat', { client_id: 'swishdm', taxonomy: { seat: 'swishdm_zeke' } }), 'swishdm')).toMatchObject({ seat: 'Zeke', board: null })
    expect(postTagsOf(row('main-seat', { client_id: 'swishdm', board_visible: true }), 'swishdm')).toMatchObject({ seat: null, board: 'on' })
    expect(postTagsOf(dated, 'risedtc')?.seat).toBeNull()
  })
  it('a dated card offers Remove date in its ⋯ menu and next to it, with Undo on the receipt', async () => {
    writes.clearScheduleDate.mockImplementationOnce(async (_id, guard) => {
      guard.onReceipt({ ...guard.draft, scheduled_at: null, updated_at: '2026-10-15T09:30:00.123456Z' })
      return { pulled: false }
    })
    const { data, items } = setup({ risedtc: [dated] })
    renderInFrame(<Calendar {...props} data={data} items={items} phone={false} pick="risedtc" />)
    fireEvent.click(document.querySelector('.cv2-mc[data-cal-id="supp"] [data-verb="card-more"]')!)
    const menu = [...document.querySelectorAll<HTMLElement>('.cv2-menu')].find(m => !m.hidden)!
    expect(within(menu).getByRole('menuitem', { name: 'Change date or time' })).toBeTruthy()
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Remove date' }))
    expect(await screen.findByText('Date removed.')).toBeTruthy()
    expect(writes.clearScheduleDate).toHaveBeenCalledWith('supp', { draft: dated, lane: 'risedtc', onReceipt: expect.any(Function) })
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  })
  it('Remove date that pulled a scheduled post of his says so, with no Undo (a put-back date would not queue it again)', async () => {
    writes.clearScheduleDate.mockResolvedValue({ pulled: true })
    const mine = row('mine', { status: 'scheduled', scheduled_at: '2026-10-20T07:00:00Z' })
    const { data, items } = setup({ ivan: [mine] })
    renderInFrame(<Calendar {...props} data={data} items={items} phone={false} pick="ivan" linkedDay="2026-10-20" />)
    const quick = document.querySelector('.cv2-day [data-verb="quick-clear"]')!
    fireEvent.click(quick)
    expect(await screen.findByText(/cancels the queued post/)).toBeTruthy()
    expect(writes.clearScheduleDate).not.toHaveBeenCalled()
    fireEvent.click(document.querySelector('.d-confirm [data-verb="cancel"]')!)
    expect(writes.clearScheduleDate).not.toHaveBeenCalled()
    fireEvent.click(quick)
    fireEvent.click(document.querySelector('.d-confirm [data-verb="confirm"]')!)
    expect(await screen.findByText('Taken off the schedule.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })
})

describe('a refused Undo', () => {
  it('lets the card snap back to the day the database holds, not the day it was moved from', async () => {
    const mine = row('mine', { status: 'scheduled', scheduled_at: '2026-10-20T07:00:00Z' })
    let swap: (r: ContentDraft[]) => void = () => {}
    function Live() {
      const [rows, setRows] = useState([mine]); swap = setRows
      const { data, items } = setup({ ivan: rows })
      return <Calendar {...props} data={data} items={items} phone={false} pick="ivan" />
    }
    renderInFrame(<Live />)
    const card = document.querySelector('.cv2-mc[data-cal-id="mine"]')!
    const start = card.closest('[data-cal-day]')!
    const target = document.querySelector('.cal-day[data-cal-day="2026-10-22"]')!
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn((x: number) => (x >= 200 ? target : start)) })
    writes.setScheduleDateAt.mockImplementationOnce(async (_id, at, guard) => {
      guard.onReceipt({ ...guard.draft, scheduled_at: at, updated_at: '2026-10-15T09:30:00.123456Z' })
      return at
    })
    pointer(card, 'pointerdown', 100, 100); pointer(window, 'pointermove', 110, 100); pointer(window, 'pointermove', 220, 100); pointer(window, 'pointerup', 220, 100)
    fireEvent.click(card)
    expect(await screen.findByText(/^Moved to /)).toBeTruthy()
    // the re-read lands: the row now holds the 22nd
    act(() => swap([row('mine', { status: 'scheduled', scheduled_at: '2026-10-22T07:00:00Z' })]))
    writes.setScheduleDateAt.mockRejectedValueOnce(new ClientRpcError('past_date', clientRpcMessage('past_date')))
    await new Promise(r => setTimeout(r, 450)) // the drag engine swallows clicks for 400 ms
    fireEvent.click(document.querySelector('.d-toasts [data-verb="undo"]')!)
    expect(await screen.findByText('Could not put it back.')).toBeTruthy()
    expect(document.querySelector('.cal-day[data-cal-day="2026-10-22"] [data-cal-id="mine"]')).toBeTruthy()
    expect(document.querySelector('.cal-day[data-cal-day="2026-10-20"] [data-cal-id="mine"]')).toBeNull()
  })
})

describe('plainWhy', () => {
  it('keeps the database’s own words, and words the rest', () => {
    expect(plainWhy(new ClientRpcError('bad_status', clientRpcMessage('bad_status')))).toMatch(/^Only a draft at Needs review or Scheduled/)
    expect(plainWhy(new Error('This post needs Mattan’s OK before it can get a date: its idea is flagged for him. Nothing changed.'))).toMatch(/needs Mattan’s OK/)
    expect(plainWhy(new Error('JWT expired'))).toMatch(/sign-in ran out/)
    expect(plainWhy(new Error('some_raw_code'))).toBe('The database refused it (some_raw_code), so nothing changed.')
  })
})

// Live audit 2026-10-15.
describe('the calendar shows what it says', () => {
  it('"2 weeks" shows two Sunday-first weeks whatever the window width', () => {
    localStorage.setItem('d-cal-view-ivan', 'lines')
    const { data, items } = setup({})
    renderInFrame(<Calendar {...props} data={data} items={items} phone={false} pick="ivan" />)
    const keys = [...document.querySelectorAll<HTMLElement>('.cv2-two .cal-day')].map(d => d.dataset.calDay)
    expect(keys).toHaveLength(14)
    expect(keys[0]).toBe('2026-10-11')
    expect(keys[13]).toBe('2026-10-24')
    expect(screen.getByText('Sun 11 Oct – Sat 24 Oct')).toBeTruthy()
  })
  it('Ivan’s X articles mark his calendar and All, never a client’s', async () => {
    xcal.fetchXCalendar.mockResolvedValue([{ id: 'x1', title: 'An article', status: 'approved', x_url: null, at: '2026-10-20T09:00:00Z' }])
    const { data, items } = setup({})
    for (const [pick, n] of [['ivan', 1], ['all', 1], ['risedtc', 0], ['arch', 0]] as const) {
      localStorage.setItem(`d-cal-view-${pick}`, 'month')
      const r = renderInFrame(<Calendar {...props} data={data} items={items} phone={false} pick={pick} />)
      // The read answers at once; a client calendar is checked after it has had time to draw a mark.
      if (n) await vi.waitFor(() => expect(document.querySelectorAll('.xmark').length).toBe(n))
      else await new Promise(res => setTimeout(res, 60))
      expect([pick, document.querySelectorAll('.xmark').length]).toEqual([pick, n])
      r.unmount()
    }
  })
  it('the client panel link opens the panel on its calendar', async () => {
    const { data, items } = setup({})
    renderInFrame(<Calendar {...props} data={data} items={items} phone={false} pick="risedtc" />)
    const a = await screen.findByRole('link', { name: /Rise panel/ })
    expect(a.getAttribute('href')).toBe('https://ivanmanfredi.com/client/risedtc-com?k=tok#calendar')
  })
  it('"Week" view renders a 7-day Monday-first column board with scheduled cards', () => {
    const post = row('wk-1', { status: 'scheduled', scheduled_at: '2026-10-15T09:00:00Z' })
    const { data, items } = setup({ ivan: [post] })
    renderInFrame(<Calendar {...props} data={data} items={items} phone={false} pick="ivan" />)
    fireEvent.click(screen.getByRole('tab', { name: 'Week' }))
    const cols = [...document.querySelectorAll<HTMLElement>('.cv5-week-grid .cv5-week-col')]
    expect(cols).toHaveLength(7)
    expect(cols[0].dataset.calDay).toBe('2026-10-12')
    expect(cols[6].dataset.calDay).toBe('2026-10-18')
    expect(document.querySelector('.cv5-week-col[data-cal-day="2026-10-15"] [data-cal-id="wk-1"]')).toBeTruthy()
  })
})
