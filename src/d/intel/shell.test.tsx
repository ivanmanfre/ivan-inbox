// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseDHash } from '../route'
import { renderInFrame } from '../test-utils'
import { COPY_HEAD, COPY_TAIL } from './deskModel'
import { cardKyle, dayOneDesk, fixtureRpc } from './fixtures'
import { DESK_CACHE_KEY } from './useIntelLive'

// The Intel shell: which page the route draws, the header, the failed and loading states, the pane, copy and keys.
// Every card text comes from the one invented fixture pack (fixtures.ts).

type RpcError = { message: string; code?: string }
const h = vi.hoisted(() => ({
  desk: null as unknown,
  deskError: null as null | { message: string; code?: string },
  gate: null as null | Promise<void>,
  other: null as null | ((name: string, args: Record<string, unknown>) => unknown),
  calls: [] as { name: string; args: Record<string, unknown> }[],
  froms: [] as string[],
}))

vi.mock('../../lib/supabase', () => {
  // The old page's table reads: any chain of filters ends in an empty answer.
  const chain = () => {
    const q: Record<string, unknown> = {}
    for (const m of ['select', 'or', 'eq', 'gte', 'order']) q[m] = () => q
    q.limit = () => Promise.resolve({ data: [], error: null })
    return q
  }
  return {
    supabase: {
      from: (table: string) => {
        h.froms.push(table)
        return table === 'intel_sources' ? { select: () => Promise.resolve({ data: [], error: null }) } : chain()
      },
      rpc: (name: string, args: Record<string, unknown> = {}) => {
        h.calls.push({ name, args })
        return (h.gate ?? Promise.resolve()).then(() => {
          if (name === 'intel_desk_v1') return h.deskError ? { data: null, error: h.deskError } : { data: h.desk, error: null }
          return { data: h.other ? h.other(name, args) : null, error: null }
        })
      },
    },
  }
})

const { default: IntelPage } = await import('./index')

const slots: HTMLElement[] = []
function page(hash = '#exp/d/intel', layout: 'desktop' | 'phone' = 'desktop') {
  // The frame owns the answer row on the Mac: give the page the two slots it draws into.
  const titleSlot = document.createElement('div')
  const toolsSlot = document.createElement('div')
  document.body.append(titleSlot, toolsSlot)
  slots.push(titleSlot, toolsSlot)
  const navigate = vi.fn()
  const r = renderInFrame(<IntelPage layout={layout} route={parseDHash(hash)} navigate={navigate} />, { hash, layout, frame: { titleSlot, toolsSlot } })
  return { ...r, navigate, titleSlot }
}
const saveCopy = (at = Date.now() - 5 * 60_000) => localStorage.setItem(DESK_CACHE_KEY, JSON.stringify({ value: dayOneDesk, at }))
const deskCalls = () => h.calls.filter(c => c.name === 'intel_desk_v1').length
// The frame around the page reads seats of its own: only the Intel reads are this page's.
const intelCalls = () => h.calls.filter(c => c.name.startsWith('intel_')).map(c => c.name)
const intelReads = () => h.froms.filter(t => t.startsWith('intel_'))
const fail = (e: RpcError) => { h.deskError = e }

// Three seats run their tests on this machine at once: the first render of a file can take seconds.
vi.setConfig({ testTimeout: 30_000 })

beforeEach(() => {
  h.desk = dayOneDesk
  h.deskError = null
  h.gate = null
  h.other = fixtureRpc
  h.calls = []
  h.froms = []
  localStorage.clear()
})
afterEach(() => {
  cleanup()
  for (const s of slots.splice(0)) s.remove()
  vi.restoreAllMocks()
})

describe('T1 · the route picks the page', () => {
  it('the default route draws the Desk from the desk read', async () => {
    const { container } = page()
    await screen.findByText(/Last pass · 11 Dec/)
    expect(container.querySelector('.its-page')).not.toBeNull()
    expect(container.querySelector('.it-page')).toBeNull()
    expect(deskCalls()).toBe(1)
    expect(intelReads()).toEqual([])
    expect(screen.getByRole('button', { name: 'Desk' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: 'Library' }).getAttribute('aria-current')).toBeNull()
    expect(screen.getByRole('link', { name: 'Old lists' }).getAttribute('href')).toBe('#exp/d/intel?view=classic')
  })

  it.each(['#exp/d/intel?view=classic', '#exp/d/intel?tab=sources', '#exp/d/intel?tab=seen'])('%s draws the old page, with one tab bar and a link back', async hash => {
    const { container } = page(hash)
    expect(container.querySelector('.it-page')).not.toBeNull()
    expect(container.querySelector('.its-page')).toBeNull()
    expect(container.querySelector('.its-tabs')).toBeNull()
    expect(container.querySelectorAll('.it-tabs')).toHaveLength(1)
    expect(screen.getByRole('link', { name: 'Back to the Desk' }).getAttribute('href')).toBe('#exp/d/intel')
    await waitFor(() => expect(intelReads()).toContain('intel_sources'))
    expect(intelCalls()).toEqual([])
  })

  it('a tab click on the old page stays on the old page, and the link back goes to the Desk', async () => {
    const { navigate } = page('#exp/d/intel?view=classic')
    fireEvent.click(await screen.findByRole('button', { name: /^Seen/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Sources/ }))
    fireEvent.click(screen.getByRole('button', { name: /^For you/ }))
    fireEvent.click(screen.getByRole('link', { name: 'Back to the Desk' }))
    expect(navigate.mock.calls.map(c => c[0])).toEqual([
      '#exp/d/intel?view=classic&tab=seen', '#exp/d/intel?view=classic&tab=sources', '#exp/d/intel?view=classic', '#exp/d/intel',
    ])
  })

  it('view=library draws the Library under the same header; the links switch by the address', async () => {
    const { navigate, titleSlot } = page('#exp/d/intel?view=library')
    await screen.findByPlaceholderText('Search these cards')
    expect(screen.getByRole('button', { name: 'Library' }).getAttribute('aria-current')).toBe('page')
    await waitFor(() => expect(titleSlot.querySelector('h1')!.textContent).toBe('8 new since the pass of 11 Dec. 12 older, never checked.'))
    // In the Library the line under the title says how many kept cards have a finding, in plain words.
    expect(titleSlot.querySelector('p')!.textContent).toBe('232 of 781 kept cards have a finding. 529 were only marked seen.')
    expect(h.calls.some(c => c.name === 'intel_library_v1')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Desk' }))
    expect(parseDHash(navigate.mock.calls[0][0] as string).query.get('view')).toBeNull()
    fireEvent.click(screen.getByRole('link', { name: 'Old lists' }))
    expect(navigate.mock.calls[1][0]).toBe('#exp/d/intel?view=classic')
  })

  it('the Desk link to the Library keeps an open card in the address', async () => {
    const id = dayOneDesk.rows[0].id
    const { navigate } = page(`#exp/d/intel?card=${id}`)
    await screen.findByText(/Last pass · 11 Dec/)
    fireEvent.click(screen.getByRole('button', { name: 'Library' }))
    const q = parseDHash(navigate.mock.calls[0][0] as string).query
    expect(q.get('view')).toBe('library')
    expect(q.get('card')).toBe(id)
  })

  it('no file of the Intel place sniffs for the rpc function', () => {
    const needle = ['typeof', 'supabase.rpc'].join(' ')
    const files: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.(tsx?|css|mjs)$/.test(name)) files.push(p)
      }
    }
    walk(join(__dirname))
    expect(files.length).toBeGreaterThan(10)
    expect(files.filter(f => readFileSync(f, 'utf8').includes(needle))).toEqual([])
  })
})

describe('T2 · the header on the day-one fixture', () => {
  it('reads the count of new cards word for word, and puts nothing on Ivan', async () => {
    const { titleSlot } = page()
    await screen.findByText(/Last pass · 11 Dec/)
    // The 12 older not-checked cards are counted in the header itself, with their fold open.
    expect(titleSlot.querySelector('h1')!.textContent).toBe('8 new since the pass of 11 Dec. 12 older, never checked.')
    expect(titleSlot.querySelector('p')!.textContent).toMatch(/^Claude owes 8\. Feed read .+\.$/)
    expect(document.body.textContent).not.toContain('Waiting on you')
    expect(document.body.textContent).not.toContain('Lines to hand off')
    expect(document.body.textContent).not.toContain('Nothing new')
    const older = screen.getByRole('button', { name: /12 older, never checked/ })
    expect(older.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('button', { name: /Agent backlog · 8/ }).getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: /Last pass · 11 Dec/ }))
    expect([...document.querySelectorAll('.itd-g-last .itr-chip')].map(c => c.textContent).slice(0, 2)).toEqual(['Built (from notes)', 'Built (from notes)'])
  })

  it('on the phone the header is in the page, and the card opens in the sheet', async () => {
    const { container } = page('#exp/d/intel', 'phone')
    await screen.findByText(/Last pass · 11 Dec/)
    expect(container.querySelector('.its-phone h1')!.textContent).toBe('8 new since the pass of 11 Dec. 12 older, never checked.')
    expect(container.querySelector('.its-pane')).toBeNull()
    fireEvent.click(container.querySelector('.itr-row button')!)
    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(container.querySelector('.its-pane')).toBeNull()
  })
})

describe('T3 · a failed read never swaps in the old page', () => {
  it('an error with a saved copy: the Desk from the copy, the refresh line, Try again reads again', async () => {
    saveCopy()
    fail({ message: 'upstream timeout', code: '57014' })
    const { container, titleSlot } = page()
    expect(titleSlot.querySelector('h1')!.textContent).toBe('8 new since the pass of 11 Dec. 12 older, never checked.')
    const line = await screen.findByRole('alert')
    expect(line.textContent).toContain('The desk did not refresh.')
    expect(line.textContent).toContain('Showing the saved copy.')
    expect(line.textContent).toMatch(/Saved copy from [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}, \d{1,2}:\d{2}\./)
    expect(screen.getByText(/Last pass · 11 Dec/)).toBeTruthy()
    expect(container.querySelector('.it-page')).toBeNull()
    expect(intelReads()).toEqual([])
    h.deskError = null
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(deskCalls()).toBe(2)
  })

  it.each([
    ['an error', { message: 'upstream timeout', code: '57014' }],
    ['a missing function', { message: 'Could not find the function public.intel_desk_v1 in the schema cache', code: 'PGRST202' }],
  ] as [string, RpcError][])('%s with no saved copy: the Failed state with a link to the old lists', async (_n, e) => {
    fail(e)
    const { container, navigate } = page()
    const box = await screen.findByRole('alert')
    expect(box.textContent).toContain('The Intel desk did not load.')
    const link = screen.getByRole('link', { name: 'Open the old lists' })
    expect(link.getAttribute('href')).toBe('#exp/d/intel?view=classic')
    expect(parseDHash(link.getAttribute('href')!).query.get('view')).toBe('classic')
    expect(container.querySelector('.it-page')).toBeNull()
    expect(container.querySelector('.itd')).toBeNull()
    expect(intelReads()).toEqual([])
    fireEvent.click(link)
    expect(navigate).toHaveBeenCalledWith('#exp/d/intel?view=classic')
    h.deskError = null
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText(/Last pass · 11 Dec/)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('an answer in the wrong shape is a failure, not an empty desk', async () => {
    h.desk = { rows: [] }
    page()
    expect((await screen.findByRole('alert')).textContent).toContain('The Intel desk did not load.')
    expect(document.body.textContent).not.toContain('Nothing new')
  })
})

describe('T4 · loading', () => {
  it('with no saved copy no count reads 0: the header is the place name over a skeleton', async () => {
    h.gate = new Promise(() => {})
    const { container, titleSlot } = page()
    expect(titleSlot.querySelector('h1')!.textContent).toBe('Intel')
    expect(titleSlot.querySelector('p')).toBeNull()
    expect(screen.getByRole('status', { name: 'Reading intel' })).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/\d/)
    expect(container.querySelector('.itd')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('T5 · a call card never links out', () => {
  it('with the call card open there is no anchor in the pane and no old dashboard address anywhere', async () => {
    const id = cardKyle.item!.id
    const { container } = page(`#exp/d/intel?card=${id}`)
    await screen.findByText(/Last pass · 11 Dec/)
    const pane = container.querySelector('.its-pane')!
    await waitFor(() => expect(h.calls.some(c => c.name === 'intel_card_v1' && c.args.p_id === id)).toBe(true))
    await waitFor(() => expect(pane.textContent).toContain(cardKyle.item!.title))
    await waitFor(() => expect(pane.querySelector('[role="status"]')).toBeNull())
    expect(pane.querySelector('a')).toBeNull()
    expect(document.body.innerHTML).not.toContain('dashboard-v2')
    expect(document.querySelectorAll('a[href*="dashboard"]')).toHaveLength(0)
  })
})

describe('fresh after a pass', () => {
  const libCalls = () => h.calls.filter(c => c.name === 'intel_library_v1').length
  const cardCalls = () => h.calls.filter(c => c.name === 'intel_card_v1').length

  it('the open card reads again when the window gets the focus, and shows the status a pass recorded with no reload', async () => {
    const row = dayOneDesk.rows[1]
    const { container } = page(`#exp/d/intel?card=${row.id}`)
    const pane = () => container.querySelector('.its-pane') as HTMLElement
    // The pane's own markup belongs to CardPane: this test reads only the card's words.
    await waitFor(() => expect(pane()?.textContent).toContain(row.title))
    expect(pane().textContent).not.toContain('Shipped in the reply router.')
    expect(cardCalls()).toBe(1)

    // Nothing changed: a focus reads the card again in the background and leaves the pane alone.
    await waitFor(async () => {
      window.dispatchEvent(new Event('focus'))
      expect(cardCalls()).toBeGreaterThan(1)
    })
    expect(pane().textContent).not.toContain('Shipped in the reply router.')

    // A pass in a chat records the card as built. He comes back to the window.
    const base = fixtureRpc('intel_card_v1', { p_id: row.id }) as { item: Record<string, unknown>; checks: unknown[] }
    const check = { ...dayOneDesk.rows[20].check!, finding: 'Shipped in the reply router.', duplicate_of: null, ivan_quote: null, pass: { pass_key: 'chat:fixture', source: 'chat', asked: 'check the intel cards', ran_at: '2026-12-12T12:00:00Z', note_file: null } }
    h.other = (name, args) => (name === 'intel_card_v1' && args.p_id === row.id
      ? { ...base, item: { ...base.item, eff_status: 'built', group: 'last', seen_at: '2026-12-12T12:00:00Z', check: dayOneDesk.rows[20].check }, checks: [check] }
      : fixtureRpc(name, args))
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(pane().textContent).toContain('Shipped in the reply router.'))
    expect(pane().textContent).toContain('Built')
    expect(pane().textContent).toContain(row.title)
  })

  it('the Library reads again when the app comes back to the front', async () => {
    page('#exp/d/intel?view=library')
    await screen.findByText('781 cards')
    expect(libCalls()).toBe(1)
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => expect(libCalls()).toBe(2))
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(libCalls()).toBe(3))
  })

  it('a failed desk refresh is said in the Library too, with the day of the saved copy', async () => {
    saveCopy()
    fail({ message: 'upstream timeout', code: '57014' })
    page('#exp/d/intel?view=library')
    const line = await screen.findByText(/The desk did not refresh\./)
    expect(line.textContent).toMatch(/Saved copy from [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}, \d{1,2}:\d{2}\./)
  })
})

describe('the open card', () => {
  it('a row tap opens the pane and writes the card into the address with no back step; Escape closes it', async () => {
    const replace = vi.spyOn(window.history, 'replaceState')
    const { container } = page()
    await screen.findByText(/Last pass · 11 Dec/)
    expect(container.querySelector('.its-pane')).toBeNull()
    expect(container.querySelector('.its-has-pane')).toBeNull()
    const id = dayOneDesk.rows[2].id
    fireEvent.click(container.querySelector(`.itr-row[data-id="${id}"] button`)!)
    expect(container.querySelector('.its-has-pane .its-pane')).not.toBeNull()
    expect(replace.mock.calls.at(-1)![2]).toBe(`#exp/d/intel?card=${id}`)
    expect(container.querySelector(`.itr-row[data-id="${id}"]`)!.className).toContain('itr-focus')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.querySelector('.its-pane')).toBeNull()
    expect(replace.mock.calls.at(-1)![2]).toBe('#exp/d/intel')
  })
})

describe('T6 · copy', () => {
  const clip = (writeText: (t: string) => Promise<void>) => Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

  it('Copy for T3 puts the instruction and each card id on the clipboard, and says so', async () => {
    const writeText = vi.fn((_t: string) => Promise.resolve())
    clip(writeText)
    page()
    fireEvent.click(await screen.findByRole('button', { name: /^Copy .+ for T3$/ }))
    const text = writeText.mock.calls[0][0]
    expect(text.startsWith(`${COPY_HEAD}\n\n1. [aaaa0001] Card about cold notes\n   Channel Two \u00b7 YouTube \u00b7 https://www.youtube.com/watch?v=fxvideo0001\n   Not checked\n`)).toBe(true)
    expect(text.endsWith(`\n\n${COPY_TAIL}`)).toBe(true)
    // Every not-checked card is in it: the 8 new and the 12 older ones in the older group.
    for (const r of dayOneDesk.rows.slice(0, 20)) expect(text).toContain(`[${r.id8}]`)
    expect(text).not.toContain('Copy for T3')
    expect(await screen.findByText('Copied 28 cards.')).toBeTruthy()
    expect(screen.getByText('Paste into T3.')).toBeTruthy()
  })

  it('a refused clipboard puts the whole list on the page in a box he can select, and says so', async () => {
    clip(() => Promise.reject(new Error('denied')))
    page()
    fireEvent.click(await screen.findByRole('button', { name: /^Copy .+ for T3$/ }))
    expect(await screen.findByText('Could not copy.')).toBeTruthy()
    expect(screen.getByText('The text is on the page. Select it and copy it by hand.')).toBeTruthy()
    const box = screen.getByRole('textbox', { name: 'The list to copy' }) as HTMLTextAreaElement
    expect(box.readOnly).toBe(true)
    expect(box.value.startsWith(COPY_HEAD)).toBe(true)
    expect(box.value.endsWith(COPY_TAIL)).toBe(true)
    for (const r of dayOneDesk.rows.slice(0, 20)) expect(box.value).toContain(`[${r.id8}]`)
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('textbox', { name: 'The list to copy' })).toBeNull()
  })

  it('a web view with no async clipboard at all still copies with the old command, or shows the box', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    const exec = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true })
    const first = page()
    fireEvent.click(await screen.findByRole('button', { name: /^Copy .+ for T3$/ }))
    expect(exec).toHaveBeenCalledWith('copy')
    expect(await screen.findByText('Copied 28 cards.')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'The list to copy' })).toBeNull()
    first.unmount()
    exec.mockReturnValue(false)
    page()
    fireEvent.click(await screen.findByRole('button', { name: /^Copy .+ for T3$/ }))
    expect(await screen.findByRole('textbox', { name: 'The list to copy' })).toBeTruthy()
    Reflect.deleteProperty(document, 'execCommand')
  })

  it('a later copy that works takes the box away', async () => {
    let refuse = true
    clip(() => (refuse ? Promise.reject(new Error('denied')) : Promise.resolve()))
    page()
    fireEvent.click(await screen.findByRole('button', { name: /^Copy .+ for T3$/ }))
    await screen.findByRole('textbox', { name: 'The list to copy' })
    refuse = false
    fireEvent.click(screen.getByRole('button', { name: /^Copy .+ for T3$/ }))
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'The list to copy' })).toBeNull())
  })

  it('the c key copies on the Mac; not with Cmd held, and not on the phone', async () => {
    const writeText = vi.fn((_t: string) => Promise.resolve())
    clip(writeText)
    const first = page()
    await screen.findByText(/Last pass · 11 Dec/)
    fireEvent.keyDown(window, { key: 'c', metaKey: true })
    expect(writeText).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'c' })
    expect(writeText).toHaveBeenCalledTimes(1)
    for (const k of ['j', 'k', 'x', 'u', 'n', 'd', 'Enter']) fireEvent.keyDown(window, { key: k })
    expect(writeText).toHaveBeenCalledTimes(1)
    first.unmount()
    page('#exp/d/intel', 'phone')
    await screen.findByText(/Last pass · 11 Dec/)
    fireEvent.keyDown(window, { key: 'c' })
    expect(writeText).toHaveBeenCalledTimes(1)
  })

  it('a copy event on a selection in the list carries the instruction and then the selection', async () => {
    const { container } = page()
    await screen.findByText(/Last pass · 11 Dec/)
    const picked = 'Card about cold notes\nCard about a reply sorting repo'
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => picked } as unknown as Selection)
    const setData = vi.fn()
    const notCancelled = fireEvent.copy(container.querySelector('.its-list .itr-row')!, { clipboardData: { setData } })
    expect(setData).toHaveBeenCalledWith('text/plain', `${COPY_HEAD}\n\n${picked}\n\n${COPY_TAIL}`)
    expect(notCancelled).toBe(false)
  })

  it('a copy event with nothing selected is left alone', async () => {
    const { container } = page()
    await screen.findByText(/Last pass · 11 Dec/)
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '' } as unknown as Selection)
    const setData = vi.fn()
    expect(fireEvent.copy(container.querySelector('.its-list .itr-row')!, { clipboardData: { setData } })).toBe(true)
    expect(setData).not.toHaveBeenCalled()
  })
})

describe('T7 · nothing to tap through', () => {
  it('the Desk has no element named Useful, Noise, Mute or Done', async () => {
    page()
    await screen.findByText(/Last pass · 11 Dec/)
    for (const name of ['Useful', 'Noise', 'Mute', 'Done']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
      expect(screen.queryByRole('link', { name })).toBeNull()
    }
  })
})

describe('Benchmarks', () => {
  const study = {
    id:'test', title:'Replies by industry', publisher:'Example Research', topic:'Outreach',
    url:'https://example.com/report', period:'2025', sample:'120 invitations',
    caveat:'Replies include declines.', checked:'2026-12-16',
    headings:['Industry','Replies'], rows:[['Retail','9%']],
  }
  it('opens a standalone report without a Desk read, filters inside rows, and shows the denominator', async () => {
    h.other = () => ({studies:[study], history:[{dimension:'Overall',label:'All seats',first_day:'2026-01-01',last_day:'2026-02-01',sent_n:100,accepted_n:20,booked_n:1}]})
    page('#exp/d/intel?view=benchmarks&bq=retail','phone')
    const title = await screen.findByText('Replies by industry')
    expect(intelCalls()).toEqual(['intel_benchmarks_v1'])
    expect(screen.getByText('1.00%')).toBeTruthy()
    fireEvent.click(title)
    expect(screen.getByRole('link',{name:/Open Example Research/}).getAttribute('href')).toBe(study.url)
    fireEvent.change(screen.getByRole('searchbox'),{target:{value:'no matches'}})
    expect(screen.queryByText('Replies by industry')).toBeNull()
    fireEvent.click(screen.getByText('Clear filters'))
    expect(screen.getByText('Replies by industry')).toBeTruthy()
  })
  it('keeps the existing library search when switching, without opening a stale card', async () => {
    const {navigate} = page('#exp/d/intel?view=library&q=hello&card=abc')
    fireEvent.click(screen.getByRole('button',{name:'Benchmarks'}))
    expect(navigate).toHaveBeenCalledWith('#exp/d/intel?view=benchmarks&q=hello')
  })
  it('reports the DM reply rate separately from accepted invites', async () => {
    const row = {dimension:'Overall',label:'All seats',first_day:'2026-05-01',last_day:'2026-05-02',sent_n:40,replied_n:11,booked_n:2}
    h.other = () => ({studies:[study], history:[], dms:[row,{...row,dimension:'Hour',label:'17:00'}]})
    page('#exp/d/intel?view=benchmarks')
    fireEvent.click(await screen.findByText('Our first LinkedIn DMs'))
    expect(screen.getByText('27.50%')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Group DMs by'),{target:{value:'Hour'}})
    expect(screen.getByText('17:00')).toBeTruthy()
  })
  it('rejects unsafe evidence and retries a failed read', async () => {
    h.other = () => ({history:[], studies:[{...study,url:'javascript:foo'}]})
    page('#exp/d/intel?view=benchmarks')
    const retry = await screen.findByRole('button',{name:'Try again'})
    h.other = () => ({history:[], studies:[study]})
    fireEvent.click(retry)
    expect(await screen.findByText(study.title)).toBeTruthy()
  })
})

describe('Weekly review', () => {
  const edit = { id: 'a', lane: 'ivan', kind: 'edit', focus: 'multiple_questions', before: 'One? Two?', after: 'One?' }
  const reply = { id: 'b', lane: 'risedtc', kind: 'reply', focus: 'overview', before: 'Can you share an overview?' }
  const batch = (...items: unknown[]) => ({ week: '2026-12-20', items })
  it('links from the desk without carrying over the open card', async () => {
    const {navigate} = page('#exp/d/intel?card=abc')
    fireEvent.click(await screen.findByRole('button', {name:'Weekly review'}))
    expect(navigate).toHaveBeenCalledWith('#exp/d/intel?view=weekly')
  })
  it.each(['phone', 'desktop'] as const)('saves the decision before revealing the reply on %s', async layout => {
    const first = { ...edit, decision: 'preference' }
    h.other = (_, args) => {
      if (args.p_choice === 'preference') return batch(first, reply)
      if (args.p_choice === 'required') return batch(first, { ...reply, after: 'Friday works!' })
      if (args.p_choice === 'skip') return batch(first, { ...reply, decision: 'skip' })
      return batch(edit, reply)
    }
    page('#exp/d/intel?view=weekly&card=abc', layout)
    await screen.findByText('One? Two?')
    expect(intelCalls()).toEqual(['intel_weekly_v1'])
    expect(screen.queryByText(/Copy .+ for T3/)).toBeNull()
    fireEvent.click(screen.getByText(/Keep follow-ups/))
    fireEvent.click(screen.getByText('Save and continue'))
    await screen.findByText(reply.before)
    expect(screen.queryByText('Friday works!')).toBeNull()
    fireEvent.click(screen.getByText('Yes, needed here'))
    fireEvent.click(screen.getByText('Save and show reply'))
    await screen.findByText('Friday works!')
    fireEvent.click(screen.getByText('Skip'))
    await screen.findByText('1 answered · 1 skipped')
    expect(h.calls.filter(c=>c.name === 'intel_weekly_v1').map(c=>c.args)).toEqual([
      {}, {p_id:'a',p_choice:'preference'}, {p_id:'b',p_choice:'required'}, {p_id:'b',p_choice:'skip'},
    ])
    expect(JSON.stringify(localStorage)).not.toContain(reply.before)
  })
  it('reloads a saved step after an uncertain write without submitting it again', async () => {
    h.other = (_,args) => args.p_id ? null : batch(reply)
    page('#exp/d/intel?view=weekly')
    fireEvent.click(await screen.findByText('Yes, needed here'))
    fireEvent.click(screen.getByText('Save and show reply'))
    const retry = await screen.findByText('Reload review')
    h.other = () => batch({...reply, after: 'Saved reply'})
    fireEvent.click(retry)
    await screen.findByText('Saved reply')
    expect(h.calls.filter(c=>c.args.p_choice)).toHaveLength(1)
    expect(screen.getByText('No, still owed')).toBeTruthy()
  })
  it('distinguishes an empty week from an unavailable review', async () => {
    h.other = () => null
    page('#exp/d/intel?view=weekly')
    const retry = await screen.findByText('Reload review')
    h.other = () => batch()
    fireEvent.click(retry)
    await screen.findByText('No examples to review yet')
  })
})
