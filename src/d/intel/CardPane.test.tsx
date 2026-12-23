// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CardPane from './CardPane'
import type { CardPaneProps } from './CardPane'
import { COPY_HEAD, copyForPass, dayLabel } from './deskModel'
import { cardDropped, cardKyle, cardNoCheck, cardSeenOnly, cardUnknown, cardVideo, fixtureRpc, libraryKept, noteBody, noteBodyMissing } from './fixtures'
import { NoteReader } from './NoteReader'
import type { CardDetail, CardItem, LoadCard, LoadNoteBody, NoteBody } from './types'

// Every card and note text here comes from the shared fixture pack. The loaders are fakes built on it.
const cardOf = (id: string): CardDetail => fixtureRpc('intel_card_v1', { p_id: id }) as CardDetail
const fixtureCard = () => vi.fn<LoadCard>(async id => cardOf(id))
const fixtureNote = () => vi.fn<LoadNoteBody>(async ask =>
  fixtureRpc('intel_note_body_v1', 'noteId' in ask ? { p_note_id: ask.noteId } : { p_memory_path: ask.memoryPath }) as NoteBody)
const itemOf = (c: CardDetail): CardItem => c.item as CardItem

function mount(card: CardDetail | null, over: Partial<CardPaneProps> = {}) {
  const id = card?.item?.id ?? 'ffffffff-0000-4000-8000-000000000000'
  const props: CardPaneProps = {
    id, layout: 'desktop', loadCard: vi.fn<LoadCard>(async () => card), loadNote: fixtureNote(), onClose: vi.fn(), onCopy: vi.fn(), ...over,
  }
  const view = render(<div className="d-app d-desktop"><CardPane {...props} /></div>)
  return { ...view, props }
}
const headings = (c: HTMLElement) => [...c.querySelectorAll('.itp-sec h3')].map(h => (h.firstChild?.textContent ?? '').trim())

afterEach(() => cleanup())

describe('Card pane: opening', () => {
  it('opens straight from an id with no list on the page (what a card link needs)', async () => {
    const loadCard = fixtureCard()
    const id = itemOf(cardVideo).id
    mount(null, { id, loadCard })
    expect(loadCard).toHaveBeenCalledTimes(1)
    expect(loadCard).toHaveBeenCalledWith(id)
    expect(screen.getByRole('status', { name: 'Loading the card' })).toBeTruthy()
    await screen.findByRole('heading', { name: itemOf(cardVideo).title })
  })

  it('reads again when the id changes', async () => {
    const loadCard = fixtureCard()
    const loadNote = fixtureNote()
    const noop = () => {}
    const pane = (id: string) => <div className="d-app"><CardPane id={id} layout="desktop" loadCard={loadCard} loadNote={loadNote} onClose={noop} onCopy={noop} /></div>
    const { rerender } = render(pane(itemOf(cardVideo).id))
    await screen.findByRole('heading', { name: itemOf(cardVideo).title })
    rerender(pane(itemOf(cardKyle).id))
    await screen.findByRole('heading', { name: itemOf(cardKyle).title })
    expect(loadCard.mock.calls.map(c => c[0])).toEqual([itemOf(cardVideo).id, itemOf(cardKyle).id])
  })

  it('draws the sections in order', async () => {
    const { container } = mount(cardVideo)
    await screen.findByRole('heading', { name: itemOf(cardVideo).title })
    // Reading order: the verdict, what the source says, what to try, then the history, the notes and the source link.
    expect(headings(container)).toEqual(['What the pass found', 'What it says', 'Try', 'Earlier checks', 'Moments weighed', 'Notes', 'Source'])
  })

  it('a failed read names the card and Try again reads again', async () => {
    let fail = true
    const loadCard = vi.fn<LoadCard>(async id => (fail ? null : cardOf(id)))
    mount(null, { id: itemOf(cardNoCheck).id, loadCard })
    await screen.findByText('This card did not load.')
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByRole('heading', { name: itemOf(cardNoCheck).title })
    expect(loadCard).toHaveBeenCalledTimes(2)
  })

  it('a thrown read is a failed read', async () => {
    mount(null, { loadCard: vi.fn<LoadCard>(() => Promise.reject(new Error('down'))) })
    await screen.findByText('This card did not load.')
  })

  it('an unknown id says the card is gone and Close closes', async () => {
    const { props } = mount(cardUnknown)
    await screen.findByText('This card is not in the feed any more.')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })
})

describe('Card pane: what the pass found', () => {
  it('shows the newest check with its verdict word, reason, date and where it came from', async () => {
    mount(cardVideo)
    const sec = within(await screen.findByRole('region', { name: 'What the pass found' }))
    const check = cardVideo.checks[0]
    expect(sec.getByText('Built (from notes)')).toBeTruthy()
    expect(sec.getByText(check.reason)).toBeTruthy()
    expect(sec.getByText(`Checked by Claude on ${dayLabel(check.checked_at)}. From an old pass note.`)).toBeTruthy()
  })

  it('a result of the daily check says it was automatic and gives a next step nobody owes yet', async () => {
    const first = cardVideo.checks[0]
    const auto = { ...first, status: 'test' as const, source: 'auto' as const, confidence: 'live' as const, finding: 'We do not test this.', owed: 'Run 20 notes', owed_by: null, pass: { ...first.pass, source: 'auto' as const } }
    const { container } = mount({ ...cardVideo, item: { ...itemOf(cardVideo), eff_status: 'test', check: auto }, checks: [auto, auto] })
    const sec = within(await screen.findByRole('region', { name: 'What the check found' }))
    expect(sec.getByText('Worth testing')).toBeTruthy()
    expect(sec.getByText(`Checked automatically on ${dayLabel(auto.checked_at)}.`)).toBeTruthy()
    expect(sec.getByText('Next step:').parentElement!.textContent).toBe('Next step: Run 20 notes')
    expect(container.textContent).not.toContain('Owed by')
  })

  it('lists every earlier check with its date, verdict word, reason and what is owed by whom', async () => {
    mount(cardVideo)
    const sec = within(await screen.findByRole('region', { name: 'Earlier checks' }))
    const old = cardVideo.checks[1]
    expect(sec.getAllByRole('listitem')).toHaveLength(1)
    expect(sec.getByText(dayLabel(old.checked_at))).toBeTruthy()
    expect(sec.getByText('Test owed')).toBeTruthy()
    expect(sec.getByText(old.reason, { exact: false })).toBeTruthy()
    expect(sec.getByText(`Owed by Claude: ${old.owed}`)).toBeTruthy()
  })

  it('draws Earlier checks only when the card has more than one check', async () => {
    const one = cardOf(libraryKept.rows[4].id)
    expect(one.checks).toHaveLength(1)
    const { container } = mount(one)
    await screen.findByRole('heading', { name: itemOf(one).title })
    expect(headings(container)).not.toContain('Earlier checks')
    expect(headings(container)[0]).toBe('What the pass found')
    const sec = within(screen.getByRole('region', { name: 'What the pass found' }))
    expect(sec.getByText('Test owed')).toBeTruthy()
    expect(sec.getByText(`Owed by Claude:`)).toBeTruthy()
    expect(sec.getByText(one.checks[0].owed as string, { exact: false })).toBeTruthy()
  })

  it('a new card says no pass has looked at it', async () => {
    const { container } = mount(cardNoCheck)
    expect(await screen.findByText('The feed kept this. No pass has looked at it.')).toBeTruthy()
    expect(headings(container)[0]).toBe('Not checked yet')
    expect(container.querySelector('.itp-chip')).toBeNull()
  })

  it('a seen card with no verdict says so, with the date it was marked', async () => {
    const seen = itemOf(cardSeenOnly)
    expect(seen.seen_at).toBeTruthy()
    // No note and no write-up on file: the honest words, with the date of the pass.
    mount({ ...cardSeenOnly, notes: [], memory: [] })
    expect(await screen.findByText(`Gone through in the pass of ${dayLabel(seen.seen_at)}. The finding was not written down then.`)).toBeTruthy()
    expect(screen.queryByText(/Checked by/)).toBeNull()
    expect(screen.queryByText('A full write-up exists.')).toBeNull()
  })

  it('a seen card with a write-up leads with the write-up and never says nothing was written down', async () => {
    const seen = itemOf(cardSeenOnly)
    const loadNote = fixtureNote()
    for (const extra of [{ notes: cardVideo.notes.filter(n => n.kind === 'deep_read'), memory: [] }, { notes: [], memory: cardVideo.memory }]) {
      mount({ ...cardSeenOnly, ...extra }, { loadNote })
      const sec = within(await screen.findByRole('region', { name: 'The pass' }))
      expect(sec.getByText('A full write-up exists.')).toBeTruthy()
      expect(sec.getByText(`Gone through in the pass of ${dayLabel(seen.seen_at)}.`)).toBeTruthy()
      expect(screen.queryByText(/not written down/)).toBeNull()
      fireEvent.click(sec.getByRole('button', { name: 'Open the write-up' }))
      await screen.findByRole('button', { name: 'Back to the card' })
      cleanup()
    }
    expect(loadNote).toHaveBeenCalledWith({ noteId: cardVideo.notes.filter(n => n.kind === 'deep_read')[0].id })
    expect(loadNote).toHaveBeenCalledWith({ memoryPath: cardVideo.memory[0].path })
  })

  it('a long block is held to four lines until More is pressed, and a short one has no key', async () => {
    const long = Array.from({ length: 12 }, () => itemOf(cardNoCheck).title).join('. ')
    expect(long.length).toBeGreaterThan(240)
    const { container } = mount({ ...cardNoCheck, item: { ...itemOf(cardNoCheck), what_new: long, try_this: 'Short.' } })
    const says = within(await screen.findByRole('region', { name: 'What it says' }))
    const text = says.getByText(long)
    expect(text.className).toContain('itp-cl')
    const more = says.getByRole('button', { name: 'More' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(more)
    expect(says.getByText(long).className).not.toContain('itp-cl')
    fireEvent.click(says.getByRole('button', { name: 'Less' }))
    expect(says.getByText(long).className).toContain('itp-cl')
    // What it says and Try are two blocks; the short one has no key.
    const tryIt = within(screen.getByRole('region', { name: 'Try' }))
    expect(tryIt.getByText('Short.')).toBeTruthy()
    expect(tryIt.queryByRole('button')).toBeNull()
    expect(container.querySelectorAll('.itp-clamp')).toHaveLength(2)
  })

  it('a dropped card gives the reason of the feed', async () => {
    mount(cardDropped)
    expect(await screen.findByText(`Dropped by the feed: ${itemOf(cardDropped).drop_reason}`)).toBeTruthy()
  })

  it('a check set by a rule is never called checked', async () => {
    const ruled = cardOf(libraryKept.rows[23].id)
    expect(ruled.checks[0].confidence).toBe('rule')
    mount(ruled)
    expect(await screen.findByText(`Set by a rule on ${dayLabel(ruled.checks[0].checked_at)}. Not checked.`)).toBeTruthy()
    expect(screen.queryByText(/Checked by/)).toBeNull()
  })
})

describe('Card pane: the card and its links', () => {
  it('a video shows the thumbnail and where to start watching', async () => {
    const { container } = mount(cardVideo)
    const link = await screen.findByRole('link', { name: /Watch from 6:05/ })
    expect(link.getAttribute('href')).toBe(`${itemOf(cardVideo).url}&t=365s`)
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noreferrer')
    expect(container.querySelector('.itp-thumb img')?.getAttribute('src')).toMatch(/^https:\/\/i\.ytimg\.com\/vi\//)
    expect(within(screen.getByRole('region', { name: 'Source' })).getByRole('link', { name: /Watch from 6:05/ })).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'What it says' })).getByText(itemOf(cardVideo).what_new as string)).toBeTruthy()
    const tryIt = within(screen.getByRole('region', { name: 'Try' }))
    expect(tryIt.getByText(itemOf(cardVideo).try_this as string)).toBeTruthy()
    expect(tryIt.getByText('Applies to:')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Quote and proof' })).getByText(`"${itemOf(cardVideo).quote}"`, { exact: false })).toBeTruthy()
  })

  it('a text card has one link out with the label of its kind', async () => {
    const { container } = mount(cardNoCheck)
    await screen.findByRole('heading', { name: itemOf(cardNoCheck).title })
    const links = container.querySelectorAll('a')
    expect(links).toHaveLength(1)
    expect(links[0].getAttribute('href')).toBe(itemOf(cardNoCheck).url)
    expect(links[0].getAttribute('rel')).toBe('noreferrer')
  })

  it('a call card has no link at all, and its moments are listed', async () => {
    const { container } = mount(cardKyle)
    await screen.findByRole('heading', { name: itemOf(cardKyle).title })
    expect(container.querySelectorAll('a')).toHaveLength(0)
    expect(container.innerHTML).not.toContain('dashboard-v2')
    const sec = within(screen.getByRole('region', { name: 'Moments weighed' }))
    expect(sec.getAllByRole('listitem')).toHaveLength(2)
    expect(sec.getByText('Member A')).toBeTruthy()
    expect(sec.getAllByText('Group call, week 49')).toHaveLength(2)
  })

  it('never links a call card or the old web dashboard, even if a url arrives', async () => {
    const old = 'https://example.com/dashboard-v2/fixture'
    const kyle = mount({ ...cardKyle, item: { ...itemOf(cardKyle), url: old } })
    await screen.findByRole('heading', { name: itemOf(cardKyle).title })
    expect(kyle.container.querySelectorAll('a')).toHaveLength(0)
    cleanup()
    const text = mount({ ...cardNoCheck, item: { ...itemOf(cardNoCheck), url: old } })
    await screen.findByRole('heading', { name: itemOf(cardNoCheck).title })
    expect(text.container.querySelectorAll('a')).toHaveLength(0)
    expect(text.container.querySelectorAll('[href*="dashboard-v2"]')).toHaveLength(0)
    cleanup()
    const script = mount({ ...cardNoCheck, item: { ...itemOf(cardNoCheck), url: 'javascript:alert(1)' } })
    await screen.findByRole('heading', { name: itemOf(cardNoCheck).title })
    expect(script.container.querySelectorAll('a')).toHaveLength(0)
  })

  it('Copy for T3 hands over the one-card text', async () => {
    const { props } = mount(cardVideo)
    fireEvent.click(await screen.findByRole('button', { name: 'Copy for T3' }))
    const [text, toast] = (props.onCopy as ReturnType<typeof vi.fn>).mock.calls[0] as [string, string]
    expect(text).toBe(copyForPass([itemOf(cardVideo)]))
    expect(text.startsWith(COPY_HEAD)).toBe(true)
    expect(text).toContain(`[${itemOf(cardVideo).id8}]`)
    expect(text).not.toContain('Copy for T3')
    expect(toast).toBe('Copied 1 card.')
  })

  it('has no vote, pick or rating control', async () => {
    mount(cardVideo)
    await screen.findByRole('heading', { name: itemOf(cardVideo).title })
    for (const name of [/useful/i, /noise/i, /mute/i, /^done$/i]) expect(screen.queryByRole('button', { name })).toBeNull()
  })
})

describe('Card pane: notes', () => {
  it('lists the write-up and the memory note, and opens each in the reader', async () => {
    const loadNote = fixtureNote()
    mount(cardVideo, { loadNote })
    const sec = within(await screen.findByRole('region', { name: 'Notes' }))
    expect(sec.getByText(cardVideo.notes[0].title)).toBeTruthy()
    expect(sec.getByText('about 8 min read')).toBeTruthy()
    expect(sec.getByText(cardVideo.memory[0].title)).toBeTruthy()
    const open = sec.getAllByRole('button', { name: 'Read the full write-up' })
    expect(open).toHaveLength(2)

    fireEvent.click(open[0])
    expect(loadNote).toHaveBeenLastCalledWith({ noteId: cardVideo.notes[0].id })
    await screen.findByText(/sorts every reply into four piles/)
    expect(screen.queryByRole('region', { name: 'What it says' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Back to the card' }))
    const again = within(screen.getByRole('region', { name: 'Notes' }))
    fireEvent.click(again.getAllByRole('button', { name: 'Read the full write-up' })[1])
    expect(loadNote).toHaveBeenLastCalledWith({ memoryPath: cardVideo.memory[0].path })
    await screen.findByRole('heading', { name: cardVideo.memory[0].title })
  })

  it('Escape shuts the reader first and leaves the pane open', async () => {
    const { props } = mount(cardVideo)
    const sec = within(await screen.findByRole('region', { name: 'Notes' }))
    fireEvent.click(sec.getAllByRole('button', { name: 'Read the full write-up' })[0])
    await screen.findByRole('button', { name: 'Back to the card' })
    const outer = vi.fn()
    window.addEventListener('keydown', outer)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    window.removeEventListener('keydown', outer)
    await screen.findByRole('region', { name: 'What it says' })
    expect(outer).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()
  })
})

describe('Note reader', () => {
  const reader = (load: LoadNoteBody, onBack = vi.fn()) => {
    const view = render(<div className="d-app"><NoteReader ask={{ noteId: cardVideo.notes[0].id }} title={cardVideo.notes[0].title} load={load} onBack={onBack} /></div>)
    return { ...view, onBack }
  }

  it('loads by the ask and shows the note as text', async () => {
    const load = fixtureNote()
    const { onBack } = reader(load)
    expect(screen.getByRole('status', { name: 'Loading the note' })).toBeTruthy()
    expect(load).toHaveBeenCalledWith({ noteId: cardVideo.notes[0].id })
    await screen.findByText(/Our router already splits yes from no/)
    expect(screen.getByRole('heading', { name: cardVideo.notes[0].title })).toBeTruthy()
    // The numbered steps of the fixture note come out as a list.
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Back to the card' }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('renders a heading, a list and a link, and nothing in the text can become markup', async () => {
    // The words are the fixture note's. Only the marks around them are added here.
    const lines = (noteBody.body as string).split('\n').filter(Boolean)
    const good = itemOf(cardNoCheck).url as string
    const body = [
      '---', 'name: fixture', '---',
      `# ${lines[0]}`,
      lines[1],
      `## ${lines[3]}`,
      `- ${lines[4]}`,
      `- [${lines[5]}](${good})`,
      `Plain address: ${good}.`,
      `[${lines[6]}](javascript:alert(1))`,
      'https://example.com/dashboard-v2/fixture',
      '<img src=x onerror="alert(1)"><script>alert(1)</script>',
      '```', '<b>kept as written</b>', '```',
    ].join('\n')
    const { container } = reader(vi.fn<LoadNoteBody>(async () => ({ ...noteBody, body })))
    await screen.findByRole('heading', { name: lines[0] })
    expect(screen.getByRole('heading', { name: lines[3] })).toBeTruthy()
    expect(container.querySelectorAll('.itp-note-body ul li')).toHaveLength(2)

    const links = [...container.querySelectorAll('.itp-note-body a')]
    expect(links.map(a => a.getAttribute('href'))).toEqual([good, good])
    expect(links[0].textContent).toBe(lines[5])
    for (const a of links) { expect(a.getAttribute('target')).toBe('_blank'); expect(a.getAttribute('rel')).toBe('noreferrer') }

    // Unsafe or unwanted targets stay as text. Tags in the note stay as text.
    expect(container.querySelectorAll('[href^="javascript"], [href*="dashboard-v2"]')).toHaveLength(0)
    expect(container.querySelectorAll('.itp-note-body img, .itp-note-body script, .itp-note-body b')).toHaveLength(0)
    expect(screen.getByText(/<script>alert\(1\)<\/script>/)).toBeTruthy()
    expect(screen.getByText('<b>kept as written</b>')).toBeTruthy()
    expect(screen.getByText(`[${lines[6]}](javascript:alert(1))`, { exact: false })).toBeTruthy()
    // The front matter of a memory file is not shown.
    expect(screen.queryByText(/name: fixture/)).toBeNull()
  })

  it('a fenced block, a table and a drawn diagram keep their spacing in a box; bold and code lose their marks', async () => {
    const body = [
      `# ${cardVideo.notes[0].title}`,
      'Plain line with **bold words** and `a_code_span` in it.',
      '',
      '*A leaning line.* And 2 * 3 * 4 stays.',
      '---',
      '```text',
      '+-----+     +-----+',
      '| one | --> | two |   **not bold here**',
      '```',
      '| Step | What |',
      '|------|------|',
      '| 1 | `first` |',
      '> A quoted line.',
      '┌──────┐',
      '│ box  │',
      '└──────┘',
      'Last line.',
    ].join('\n')
    const { container } = reader(vi.fn<LoadNoteBody>(async () => ({ ...noteBody, body })))
    await screen.findByText('Last line.')
    const pres = [...container.querySelectorAll('.itp-note-body pre')].map(p => p.textContent)
    expect(pres).toHaveLength(3)
    expect(pres[0]).toBe('+-----+     +-----+\n| one | --> | two |   **not bold here**')
    // A table keeps its pipes and loses the code and bold marks between them.
    expect(pres[1]).toBe('| Step | What |\n|------|------|\n| 1 | first |')
    expect(pres[2]).toBe('┌──────┐\n│ box  │\n└──────┘')
    // Prose: the marks are gone, the words are kept.
    expect(container.querySelector('.itp-note-body strong')?.textContent).toBe('bold words')
    expect(container.querySelector('.itp-note-body code')?.textContent).toBe('a_code_span')
    const prose = container.querySelector('.itp-note-body p')?.textContent ?? ''
    expect(prose).toBe('Plain line with bold words and a_code_span in it.')
    expect(container.querySelector('.itp-note-body em')?.textContent).toBe('A leaning line.')
    expect(screen.getByText('And 2 * 3 * 4 stays.', { exact: false })).toBeTruthy()
    expect(container.querySelectorAll('.itp-note-body hr')).toHaveLength(1)
    expect(container.querySelector('.itp-note-body blockquote')?.textContent).toBe('A quoted line.')
    // The first heading repeats the title above it, so it is drawn once.
    expect(screen.getAllByRole('heading', { name: cardVideo.notes[0].title })).toHaveLength(1)
    expect(container.innerHTML).not.toContain('dangerouslySetInnerHTML')
  })

  it('a note that opens with a rule and no front matter keeps its text', async () => {
    reader(vi.fn<LoadNoteBody>(async () => ({ ...noteBody, body: '---\nKept line one.\n---\nKept line two.' })))
    await screen.findByText('Kept line one.')
    expect(screen.getByText('Kept line two.')).toBeTruthy()
  })

  it('a very long note draws its first part and waits for Show the rest', async () => {
    const para = (i: number) => `Paragraph ${i}. ${'word '.repeat(190)}`
    const body = Array.from({ length: 120 }, (_, i) => para(i)).join('\n\n')
    expect(body.length).toBeGreaterThan(100_000)
    const { container } = reader(vi.fn<LoadNoteBody>(async () => ({ ...noteBody, body })))
    await screen.findByText(/^Paragraph 0\./)
    const first = container.querySelectorAll('.itp-note-body p').length
    expect(first).toBeGreaterThan(10)
    expect(first).toBeLessThan(40)
    expect(screen.queryByText(/^Paragraph 119\./)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Show the rest/ }))
    expect(container.querySelectorAll('.itp-note-body p')).toHaveLength(120)
    expect(screen.getByText(/^Paragraph 119\./)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Show the rest/ })).toBeNull()
  })

  it('a failed read names the note and Try again reads again', async () => {
    let fail = true
    const load = vi.fn<LoadNoteBody>(async () => (fail ? null : noteBody))
    reader(load)
    await screen.findByText('The note did not load.')
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText(/Our router already splits yes from no/)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('a note that is gone says so with no Try again, and a note with no text says so', async () => {
    reader(vi.fn<LoadNoteBody>(async () => noteBodyMissing))
    await screen.findByText('This note is not on file any more.')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    cleanup()
    reader(vi.fn<LoadNoteBody>(async () => ({ ...noteBody, body: '  \n' })))
    await screen.findByText('This note has no text.')
    await waitFor(() => expect(screen.queryByText('The note did not load.')).toBeNull())
  })
})

describe('Intel source notes', () => {
  it('shows review coverage, sampled frames, and every observation beyond the old limits', async () => {
    const segments = Array.from({ length: 49 }, (_, i) => ({
      at: i === 48 ? '1:04:09' : '02:30', detail: 'Finding ' + i,
      topic: i < 40 ? 'Selling' : 'Hiring', value: 'know' as const,
    }))
    mount({ ...cardVideo, item: { ...itemOf(cardVideo), segments, review_scope: {
      medium: 'transcript', available_chars: 20000, read_chars: 19000, topics: 3, topics_read: 2,
      topics_with_notes: 2, visuals: 'sampled', visual_frames: 12, completeness: 'partial', completeness_notes: 5,
      limitations: ['Final chapter unavailable.'],
    } } })
    const sec = within(await screen.findByRole('region', {name:'Source notes'}))
    expect(sec.getByText(/19,000 of 20,000 supplied transcript characters reviewed/)).toBeTruthy()
    expect(sec.getByText(/2 of 3 topics reviewed/)).toBeTruthy()
    expect(sec.getByText(/2 topics with notes/)).toBeTruthy()
    expect(sec.getByText(/5 extra notes from the second review/)).toBeTruthy()
    expect(sec.getByText(/12 sampled video frames checked/)).toBeTruthy()
    expect(sec.getByText('Final chapter unavailable.')).toBeTruthy()
    expect(sec.getAllByRole('listitem')).toHaveLength(49)
    expect(sec.getByRole('link', {name: '1:04:09'}).getAttribute('href')).toContain('t=3849s')
    expect(sec.getByRole('heading', {name:'Hiring'})).toBeTruthy()
    fireEvent.change(sec.getByLabelText('Filter by topic'), {target:{value:'1'}})
    expect(sec.getAllByRole('listitem')).toHaveLength(9)
    expect(sec.getByText('Finding 48')).toBeTruthy()
    expect(sec.queryByText('Finding 1')).toBeNull()
  })

  it('filters by value and keeps older, unclassified notes available', async () => {
    mount({ ...cardVideo, item: { ...itemOf(cardVideo), segments: [
      {topic:'Sales', value:'implement', detail:'Use a fit screen.'},
      {topic:'Sales', value:'test', detail:'Compare trial length.'},
      {topic:'Costs', value:'know', detail:'Costs varied.'},
      {topic:'Costs', value:'remember', detail:'Review after renewal.'},
      {detail:'Older note.'},
    ] } }, {layout:'phone'})
    const sec = within(await screen.findByRole('region', {name:'Source notes'}))
    const select = sec.getByLabelText('Filter by value')
    for (const [label, expected] of [['Worth implementing','Use a fit screen.'],['Worth testing','Compare trial length.'],
      ['Worth knowing','Costs varied.'],['Worth remembering','Review after renewal.'],['Unclassified','Older note.']]) {
      const option = within(select).getByRole('option', {name:label}) as HTMLOptionElement
      fireEvent.change(select,{target:{value:option.value}})
      expect(sec.getAllByRole('listitem')).toHaveLength(1)
      expect(sec.getByText(expected)).toBeTruthy()
    }
    fireEvent.change(sec.getByLabelText('Filter by topic'), {target:{value:'0'}})
    expect(sec.getByText('No notes match these filters.')).toBeTruthy()
    fireEvent.change(select,{target:{value:''}})
    expect(sec.getAllByRole('listitem')).toHaveLength(2)
  })

  it('folds repeats by original index and keeps their times and filters available', async () => {
    mount({ ...cardVideo, item: { ...itemOf(cardVideo), review_scope: { notes: 4 }, segments: [
      {},
      { topic: 'Sales', value: 'test', at: '01:00', detail: 'Ask about fit.' },
      { topic: 'Sales', value: 'test', at: '03:30', detail: 'Ask about fit again.', repeat_of: 1 },
      { topic: 'Trials', value: 'know', at: '04:03', detail: 'Another example.', repeat_of: 1, call: 'Q&A' },
      { topic: 'Trials', value: 'test', detail: 'Compare trial lengths.' },
    ] } }, { layout: 'phone' })
    const sec = within(await screen.findByRole('region', { name: 'Source notes' }))
    expect(sec.getByText('2 of 4')).toBeTruthy()
    expect(sec.queryByText(/The review recorded/)).toBeNull()
    expect(sec.queryByText('Ask about fit again.')).toBeNull()
    expect(sec.queryByText('Another example.')).toBeNull()
    const primary = sec.getByText('Compare trial lengths.')
    const toggle = sec.getByRole('button', { name: 'Show 2 repeated notes', expanded: false })
    fireEvent.click(toggle)
    expect(sec.getAllByRole('listitem')).toHaveLength(4)
    expect(sec.getByRole('link', { name: '03:30' }).getAttribute('href')).toContain('t=210s')
    expect(sec.getByText('Worth knowing · Q&A')).toBeTruthy()
    fireEvent.click(sec.getByRole('button', { name: 'Hide 2 repeated notes', expanded: true }))
    expect(sec.getByText('Compare trial lengths.')).toBe(primary)
    fireEvent.change(sec.getByLabelText('Filter by topic'), { target: { value: '1' } })
    expect(sec.getByText('Compare trial lengths.')).toBeTruthy()
    fireEvent.change(sec.getByLabelText('Filter by value'), { target: { value: '1' } })
    expect(sec.queryByText('No notes match these filters.')).toBeNull()
    fireEvent.click(sec.getByRole('button', { name: 'Show 1 repeated note' }))
    expect(sec.getAllByRole('listitem')).toHaveLength(1)
    expect(sec.getByText('Another example.')).toBeTruthy()
    expect(sec.getByRole('link', { name: '04:03' }).getAttribute('href')).toContain('t=243s')
  })

  it('keeps malformed references, cycles and chains visible while folding direct references', async () => {
    mount({ ...cardVideo, item: { ...itemOf(cardVideo), segments: [
      { detail: 'Primary' }, {},
      { detail: 'Empty target', repeat_of: 1 },
      { detail: 'Missing target', repeat_of: 42 },
      { detail: 'Self', repeat_of: 4 },
      { detail: 'Cycle A', repeat_of: 6 },
      { detail: 'Cycle B', repeat_of: 5 },
      { detail: 'Negative', repeat_of: -1 },
      { detail: 'Fraction', repeat_of: 0.5 },
      { detail: 'Wrong type', repeat_of: '0' as unknown as number },
      { detail: 'Repeat', repeat_of: 0 },
      { detail: 'Chain', repeat_of: 10 },
    ] } })
    const sec = within(await screen.findByRole('region', { name: 'Moments weighed' }))
    expect(sec.getAllByRole('listitem')).toHaveLength(10)
    expect(sec.queryByText('Repeat')).toBeNull()
    expect(sec.getByRole('button', { name: 'Show 1 repeated note' })).toBeTruthy()
  })

  it('identifies older preview-only reviews without implying timed video coverage', async () => {
    const limit = 'Only public preview stills were available. They have no reliable timestamps.'
    mount({ ...cardVideo, item: { ...itemOf(cardVideo), review_scope: {
      visuals: 'sampled', visual_frames: 3, limitations: [limit],
    } } })
    const sec = within(await screen.findByRole('region', { name: 'Source notes' }))
    expect(sec.getByText(/3 public preview stills checked/)).toBeTruthy()
    expect(sec.getByText(limit)).toBeTruthy()
    expect(sec.queryByText(/video frames/)).toBeNull()
  })

  it('distinguishes preview stills and a summary-only keep from linked evidence', async () => {
    mount({ ...cardVideo, item: { ...itemOf(cardVideo), review_scope: {
      visuals: 'sampled', visual_source: 'preview', visual_frames: 1, explanation: 'summary only',
    } } })
    const sec = within(await screen.findByRole('region', { name: 'Source notes' }))
    expect(sec.getByText(/1 public preview still checked/)).toBeTruthy()
    expect(sec.getByText(/no reliable timestamps/)).toBeTruthy()
    expect(sec.getByText(/Only a summary was saved/)).toBeTruthy()
  })

  it('dates the evidence check relative to the original decision and identifies timed frames', async () => {
    mount({ ...cardVideo, item: { ...itemOf(cardVideo), review_scope: {
      visuals: 'sampled', visual_source: 'timed', visual_frames: 2, explanation: 'retrospective',
    } } })
    const sec = within(await screen.findByRole('region', { name: 'Source notes' }))
    expect(sec.getByText(/2 timestamped video frames checked/)).toBeTruthy()
    expect(sec.getByText(/evidence was checked after the original decision/)).toBeTruthy()
  })

  it('keeps the original linked observation and timestamp available across filters', async () => {
    mount({ ...cardVideo, item: { ...itemOf(cardVideo), segments: [
      {}, { topic: 'Sales', at: '01:15', who: 'Host', detail: 'Start with fit.' },
      { topic: 'Hiring', detail: 'Time to hire.' },
    ], review_scope: { explanation: 'linked', evidence_index: 1 } } })
    const sec = within(await screen.findByRole('region', { name: 'Source notes' }))
    const evidence = within(sec.getByRole('group', { name: 'Evidence for this decision' }))
    fireEvent.change(sec.getByLabelText('Filter by topic'), { target: { value: '1' } })
    expect(sec.getAllByRole('listitem')).toHaveLength(1)
    expect(evidence.getByText('Host')).toBeTruthy()
    expect(evidence.getByText('Start with fit.')).toBeTruthy()
    expect(evidence.getByRole('link', { name: '01:15' }).getAttribute('href')).toContain('t=75s')
  })

  it('marks a later match without attributing it to the original decision', async () => {
    mount({ ...cardVideo, item: { ...itemOf(cardVideo), review_scope: {
      explanation: 'retrospective', evidence_index: 0,
    } } })
    const sec = within(await screen.findByRole('region', { name: 'Source notes' }))
    const evidence = within(sec.getByRole('group', { name: 'Evidence matched later' }))
    expect(evidence.getByText('Shows the before and after of the sorting step.')).toBeTruthy()
    expect(sec.queryByText('Evidence for this decision')).toBeNull()
  })

  it('skips invalid evidence references without presenting another note as evidence', async () => {
    mount({ ...cardVideo, item: { ...itemOf(cardVideo), review_scope: {
      explanation: 'linked', evidence_index: 8,
    } } })
    const sec = within(await screen.findByRole('region', { name: 'Source notes' }))
    expect(sec.queryByText('Evidence for this decision')).toBeNull()
    expect(sec.getAllByRole('listitem')).toHaveLength(2)
  })

  it('omits the keep cue on dropped cards', async () => {
    mount({ ...cardDropped, item: { ...itemOf(cardDropped), review_scope: { explanation: 'summary only' } } })
    const sec = within(await screen.findByRole('region', { name: 'Source notes' }))
    expect(sec.queryByText(/Only a summary was saved/)).toBeNull()
  })

  it('shows limitations even when the extractor could not save a note', async () => {
    mount({ ...cardVideo, item: { ...itemOf(cardVideo), segments: null, review_scope: {
      completeness: 'unavailable', visuals: 'unavailable', notes: 2, limitations: ['Transcript was cut off.'],
    } } })
    const sec = within(await screen.findByRole('region', {name:'Source notes'}))
    expect(sec.getByText('Completeness check unavailable')).toBeTruthy()
    expect(sec.getByText('Video frames were unavailable.')).toBeTruthy()
    expect(sec.getByText('Transcript was cut off.')).toBeTruthy()
    expect(sec.getByText('No source notes were saved.')).toBeTruthy()
    expect(sec.getByText('The review recorded 2 notes. This card contains 0.')).toBeTruthy()
  })
})
