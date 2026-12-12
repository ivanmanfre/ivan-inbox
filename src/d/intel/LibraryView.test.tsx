// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fixtureRpc, libraryDropped, libraryKept } from './fixtures'
import LibraryView from './LibraryView'
import type { LibraryViewProps } from './LibraryView'
import type { IntelRow, LibraryArgs, LibrarySnap, LoadLibrary } from './types'

// The Library takes its loader as a prop; the hook file it shares a helper with imports the client.
vi.mock('../../lib/supabase', () => ({ supabase: {} }))

// Every card text here comes from the shared fixture pack. The loaders are fakes built on it.
const answer = (a: LibraryArgs): LibrarySnap =>
  fixtureRpc('intel_library_v1', { p_scope: a.scope, p_status: a.status ?? null, p_bucket: a.bucket ?? null }) as LibrarySnap
const fixtureLoad = () => vi.fn<LoadLibrary>(async a => answer(a))

function mount(over: Partial<LibraryViewProps> = {}) {
  const props: LibraryViewProps = {
    layout: 'desktop', load: fixtureLoad(), initial: {}, onArgs: vi.fn(), openId: null, onOpen: vi.fn(), ...over,
  }
  const view = render(<div className="d-app d-desktop"><LibraryView {...props} /></div>)
  return { ...view, props, load: props.load as ReturnType<typeof fixtureLoad>, onArgs: props.onArgs as ReturnType<typeof vi.fn> }
}
const rowIds = (c: HTMLElement) => [...c.querySelectorAll('li.itr-row')].map(li => li.getAttribute('data-id'))
const chipOf = (name: RegExp) => screen.getByRole('button', { name })
const search = () => screen.getByPlaceholderText('Search these cards') as HTMLInputElement

afterEach(() => cleanup())

describe('Library: loading', () => {
  it('loads once with the initial arguments and draws shared rows', async () => {
    const { load, container } = mount({ initial: { scope: 'drops' } })
    expect(load).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledWith({ scope: 'drops', limit: 1000, offset: 0 })
    await screen.findByRole('button', { name: libraryDropped.rows[0].title })
    expect(rowIds(container)).toEqual(libraryDropped.rows.map(r => r.id))
    // Every dropped card is "Dropped": the status chips are not drawn in that scope.
    expect(screen.queryByRole('button', { name: /^Seen, finding not kept/ })).toBeNull()
    expect(screen.getByText(libraryDropped.rows[0].drop_reason as string)).toBeTruthy()
  })

  it('reads the initial status, area and search once', async () => {
    const { load, container } = mount({ initial: { scope: 'keeps', status: 'built', bucket: 'none', q: 'nightly job' } })
    expect(load).toHaveBeenCalledWith({ scope: 'keeps', status: 'built', bucket: 'none', limit: 1000, offset: 0 })
    await waitFor(() => expect(rowIds(container).length).toBeGreaterThan(0))
    expect(search().value).toBe('nightly job')
    expect(rowIds(container)).toEqual([libraryKept.rows[10].id])
  })

  it('shows the kept cards with no date cut-off and the count line', async () => {
    const { container } = mount()
    await screen.findByText('781 cards')
    expect(rowIds(container)).toEqual(libraryKept.rows.map(r => r.id))
    // The oldest fixture row is months old and still listed.
    const oldest = libraryKept.rows[libraryKept.rows.length - 1]
    expect(Date.parse(libraryKept.rows[0].created_at) - Date.parse(oldest.created_at)).toBeGreaterThan(21 * 86400000)
    expect(screen.getByRole('button', { name: oldest.title })).toBeTruthy()
  })

  it('says how much of the scope is loaded and loads the next part', async () => {
    const { load } = mount()
    await screen.findByText('Showing the newest 40 of 781.')
    fireEvent.click(screen.getByRole('button', { name: 'Load 741 more' }))
    expect(load).toHaveBeenLastCalledWith({ scope: 'keeps', limit: 1000, offset: 40 })
  })

  it('draws 100 rows and shows the rest on demand', async () => {
    // 280 rows: the fixture rows seven times over, each copy with its own id.
    const many: IntelRow[] = Array.from({ length: 7 }, (_, k) => libraryKept.rows.map(r => ({ ...r, id: r.id.replace(/^cccc/, `cc${k}${k}`) }))).flat()
    const load = vi.fn<LoadLibrary>(async () => ({ ...libraryKept, total: many.length, rows: many }))
    const { container } = mount({ load })
    await waitFor(() => expect(container.querySelector('.itl-count')?.textContent).toBe('280 cards'))
    // Class lookups here: a role query over 280 rows is slow in jsdom.
    const more = () => container.querySelector('.itl-more') as HTMLButtonElement | null
    expect(rowIds(container)).toHaveLength(100)
    expect(more()?.textContent).toBe('Show 100 more')
    fireEvent.click(more() as HTMLButtonElement)
    expect(rowIds(container)).toHaveLength(200)
    expect(more()?.textContent).toBe('Show 80 more')
    fireEvent.click(more() as HTMLButtonElement)
    expect(rowIds(container)).toHaveLength(280)
    expect(more()).toBeNull()
    expect(load).toHaveBeenCalledTimes(1)
  }, 20000)
})

describe('Library: filters', () => {
  it('scope, status and area chips load with the right key and report the change', async () => {
    const { load, onArgs } = mount()
    await screen.findByText('781 cards')

    fireEvent.click(chipOf(/^Open/))
    expect(load).toHaveBeenLastCalledWith({ scope: 'keeps', status: 'open', limit: 1000, offset: 0 })
    expect(onArgs).toHaveBeenLastCalledWith(expect.objectContaining({ scope: 'keeps', status: 'open', bucket: null }))
    await waitFor(() => expect(chipOf(/^Open/).getAttribute('aria-pressed')).toBe('true'))

    // The active chip pressed again clears it.
    fireEvent.click(chipOf(/^Open/))
    expect(load).toHaveBeenLastCalledWith({ scope: 'keeps', limit: 1000, offset: 0 })
    expect(onArgs).toHaveBeenLastCalledWith(expect.objectContaining({ status: null }))

    await screen.findByRole('button', { name: /^Sales process/ })
    fireEvent.click(chipOf(/^Sales process/))
    expect(load).toHaveBeenLastCalledWith({ scope: 'keeps', bucket: 'sales', limit: 1000, offset: 0 })
    expect(onArgs).toHaveBeenLastCalledWith(expect.objectContaining({ bucket: 'sales' }))
    fireEvent.click(chipOf(/^No area/))
    expect(load).toHaveBeenLastCalledWith({ scope: 'keeps', bucket: 'none', limit: 1000, offset: 0 })

    fireEvent.click(screen.getByRole('button', { name: 'Dropped' }))
    expect(load).toHaveBeenLastCalledWith({ scope: 'drops', bucket: 'none', limit: 1000, offset: 0 })
    expect(onArgs).toHaveBeenLastCalledWith(expect.objectContaining({ scope: 'drops', status: null }))
  })

  it('status chips carry the facet counts, with Proposed and no With notes chip', async () => {
    mount()
    await screen.findByText('781 cards')
    expect(chipOf(/^Seen, finding not kept/).textContent).toBe('Seen, finding not kept529')
    expect(chipOf(/^Proposed/).textContent).toBe('Proposed101')
    expect(chipOf(/^Open/).textContent).toBe('Open8')
    expect(chipOf(/^Not checked/).textContent).toBe('Not checked20')
    expect(screen.queryByRole('button', { name: /with notes/i })).toBeNull()
  })

  it('draws no area chips when no card in the scope has an area', async () => {
    mount({ initial: { scope: 'drops' } })
    await screen.findByRole('button', { name: libraryDropped.rows[0].title })
    expect(screen.queryByRole('button', { name: /^Any area/ })).toBeNull()
  })

  it('a seen card with no finding says so in the list', async () => {
    const { container } = mount({ initial: { status: 'seen_only' } })
    await waitFor(() => expect(rowIds(container).length).toBeGreaterThan(0))
    const seen = libraryKept.rows.filter(r => r.eff_status === 'seen_only')
    expect(rowIds(container)).toEqual(seen.map(r => r.id))
    for (const li of container.querySelectorAll('li.itr-row')) {
      expect(li.querySelector('.itr-chip')!.textContent).toBe('Seen, finding not kept')
      // The row never claims the pass found nothing: it says when, and that the finding was not written down.
      expect(li.querySelector('.itr-line')!.textContent).toMatch(/^Gone through in the pass of \d{1,2} [A-Z][a-z]{2}\. The finding was not written down then\.$/)
    }
  })

  it('a kind chip filters the loaded rows with no new load', async () => {
    const { load, onArgs, container } = mount()
    await screen.findByText('781 cards')
    fireEvent.click(chipOf(/^GitHub/))
    expect(rowIds(container)).toEqual(libraryKept.rows.filter(r => r.kind === 'github').map(r => r.id))
    expect(load).toHaveBeenCalledTimes(1)
    expect(onArgs).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'github' }))
    // A kind the app has no name for still gets a chip.
    expect(chipOf(/^newsletter/)).toBeTruthy()
  })
})

describe('Library: search', () => {
  it('finds a card by its idea, in memory, with no load call', async () => {
    const { load, onArgs, container } = mount()
    await screen.findByText('781 cards')
    const q = 'walk through short video intros'
    expect(libraryKept.rows[0].what_new).toContain(q)
    fireEvent.change(search(), { target: { value: q } })
    expect(rowIds(container)).toEqual([libraryKept.rows[0].id])
    expect(screen.getByText(`1 of 40 cards matches "${q}"`)).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(1)
    expect(onArgs).toHaveBeenLastCalledWith(expect.objectContaining({ q }))
  })

  it('finds a card by the reason of its verdict', async () => {
    const { load, container } = mount()
    await screen.findByText('781 cards')
    const hits = libraryKept.rows.filter(r => r.eff_status === 'tested_no')
    expect(hits.length).toBeGreaterThan(0)
    for (const r of hits) expect(r.check?.reason).toContain('No lift')
    fireEvent.change(search(), { target: { value: 'no LIFT' } })
    expect(rowIds(container)).toEqual(hits.map(r => r.id))
    expect(screen.getByText(`${hits.length} of 40 cards match "no LIFT"`)).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('finds a card by its source', async () => {
    const { container } = mount()
    await screen.findByText('781 cards')
    fireEvent.change(search(), { target: { value: 'coaching call' } })
    expect(rowIds(container)).toEqual(libraryKept.rows.filter(r => r.kind === 'kyle').map(r => r.id))
  })

  it('a search with no match says so', async () => {
    const { container, onArgs } = mount()
    await screen.findByText('781 cards')
    fireEvent.change(search(), { target: { value: 'zzzz-nothing' } })
    expect(screen.getByText('No card matches.')).toBeTruthy()
    expect(screen.getByText('0 of 40 cards match "zzzz-nothing"')).toBeTruthy()
    expect(rowIds(container)).toHaveLength(0)
    fireEvent.change(search(), { target: { value: '' } })
    expect(rowIds(container)).toHaveLength(40)
    expect(onArgs).toHaveBeenLastCalledWith(expect.objectContaining({ q: undefined }))
  })
})

describe('Library: honest states', () => {
  it('a slow old answer never replaces a newer one', async () => {
    const waiting: { args: LibraryArgs; settle: (s: LibrarySnap | null) => void }[] = []
    const load = vi.fn<LoadLibrary>(args => new Promise(settle => { waiting.push({ args, settle }) }))
    const { container } = mount({ load })
    fireEvent.click(screen.getByRole('button', { name: 'Dropped' }))
    expect(waiting.map(w => w.args.scope)).toEqual(['keeps', 'drops'])
    await act(async () => { waiting[1].settle(libraryDropped) })
    await screen.findByRole('button', { name: libraryDropped.rows[0].title })
    await act(async () => { waiting[0].settle(libraryKept) })
    expect(rowIds(container)).toEqual(libraryDropped.rows.map(r => r.id))
    expect(screen.queryByText('781 cards')).toBeNull()
  })

  it('a failed read names what failed and Try again reads again', async () => {
    let fail = true
    const load = vi.fn<LoadLibrary>(async a => (fail ? null : answer(a)))
    mount({ load })
    await screen.findByText('The library did not load.')
    expect(screen.queryByText('No card matches.')).toBeNull()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('781 cards')
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('reads again when the window gets the focus: a status a pass recorded shows with no reload, and the rows stay up meanwhile', async () => {
    // The card is not checked at first. While he is in a chat, a pass records it as built.
    const before = libraryKept
    const target = before.rows[0]
    expect(target.eff_status).toBe('unchecked')
    const after: LibrarySnap = {
      ...before,
      rows: [{ ...target, eff_status: 'built', group: 'last', check: { ...(before.rows[10].check!), finding: 'Shipped in the nightly job.' } }, ...before.rows.slice(1)],
      facets: { ...before.facets, status: { ...before.facets.status, unchecked: 19, built: 31 } },
    }
    const waiting: ((s: LibrarySnap | null) => void)[] = []
    let first = true
    const load = vi.fn<LoadLibrary>(() => {
      if (first) { first = false; return Promise.resolve(before) }
      return new Promise(settle => { waiting.push(settle) })
    })
    const { container } = mount({ load })
    await screen.findByText('781 cards')
    const chipOfRow = () => container.querySelector(`li.itr-row[data-id="${target.id}"] .itr-chip`)!.textContent
    expect(chipOfRow()).toBe('Not checked')
    expect(chipOf(/^Not checked/).textContent).toBe('Not checked20')

    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(load).toHaveBeenCalledTimes(2)
    expect(load).toHaveBeenLastCalledWith({ scope: 'keeps', limit: 1000, offset: 0 })
    // While the second read is out the rows stay on screen: no skeleton, no jump.
    expect(rowIds(container)).toHaveLength(40)
    expect(screen.queryByText('Loading the library')).toBeNull()
    // A second focus while that read is out does not start a third.
    await act(async () => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
    expect(load).toHaveBeenCalledTimes(2)

    await act(async () => { waiting[0](after) })
    expect(chipOfRow()).toBe('Built')
    expect(chipOf(/^Not checked/).textContent).toBe('Not checked19')
    expect(chipOf(/^Built/).textContent).toBe('Built31')

    // Coming back to the app (a visibility change) reads again too.
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('a refresh that fails keeps the rows and says they may be old; Try again reads again', async () => {
    let n = 0
    const load = vi.fn<LoadLibrary>(async a => (++n === 2 ? null : answer(a)))
    const { container } = mount({ load })
    await screen.findByText('781 cards')
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    const line = await screen.findByText('The library did not refresh. These rows may be old.')
    expect(line).toBeTruthy()
    expect(rowIds(container)).toHaveLength(40)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByText('The library did not refresh. These rows may be old.')).toBeNull())
    expect(load).toHaveBeenCalledTimes(3)
    expect(rowIds(container)).toHaveLength(40)
  })

  it('counts read with a thousands mark, and a status from a hand-made link is dropped in Dropped', async () => {
    const { load } = mount({ initial: { scope: 'drops', status: 'built' } })
    expect(load).toHaveBeenCalledWith({ scope: 'drops', limit: 1000, offset: 0 })
    await screen.findByText('3,469 cards')
    expect(screen.getByText('Showing the newest 8 of 3,469.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Load 1,000 more' })).toBeTruthy()
  })

  it('a thrown read is a failed read', async () => {
    mount({ load: vi.fn<LoadLibrary>(() => Promise.reject(new Error('down'))) })
    await screen.findByText('The library did not load.')
  })

  it('no rows over a scope the facets say has cards is a failure, not an empty library', async () => {
    mount({ load: vi.fn<LoadLibrary>(async () => ({ ...libraryKept, rows: [] })) })
    await screen.findByText('The library did not load.')
    expect(screen.queryByText('No card matches.')).toBeNull()
  })

  it('a filter that matches nothing is an empty answer, not a failure', async () => {
    mount({ initial: { status: 'ruled', bucket: 'content' } })
    await screen.findByText('No card matches.')
    expect(screen.queryByText('The library did not load.')).toBeNull()
  })

  it('a row opens its card and the open row is marked', async () => {
    const open = libraryKept.rows[3]
    const { props, container } = mount({ openId: open.id })
    await screen.findByText('781 cards')
    expect(container.querySelector(`li.itr-row[data-id="${open.id}"]`)?.className).toContain('itr-focus')
    fireEvent.click(screen.getByRole('button', { name: libraryKept.rows[4].title }))
    expect(props.onOpen).toHaveBeenCalledWith(libraryKept.rows[4].id)
    expect(container.querySelector('a')).toBeNull()
  })
})
