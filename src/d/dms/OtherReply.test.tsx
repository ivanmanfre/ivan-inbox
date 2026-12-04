// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { InboxMessage, Thread } from '../../lib/inbox'

const fetchAlternate = vi.fn()
const stampChosen = vi.fn()
vi.mock('../../lib/replyPicker', async () => {
  const real = await vi.importActual<typeof import('../../lib/replyPicker')>('../../lib/replyPicker')
  return { ...real, fetchAlternate: (id: string) => fetchAlternate(id), stampChosen: (id: string, c: unknown) => stampChosen(id, c) }
})
import { OtherReply } from './OtherReply'

const draft = { id: 'd1', message_text: 'First reply' } as InboxMessage
const thread = (client_id: string) => ({ client_id, prospect_id: 'p1' }) as unknown as Thread
const alt = (none = 10) => ({ messageId: 'd1', bText: 'Second reply', probs: { A: 60, B: 90 - none, none }, pick: 'A', chosen: null })

afterEach(cleanup)
beforeEach(() => { fetchAlternate.mockReset(); stampChosen.mockReset().mockResolvedValue(undefined) })

describe('OtherReply', () => {
  it('shows the chances and puts the other reply in the draft when used', async () => {
    fetchAlternate.mockResolvedValue(alt())
    const onUse = vi.fn()
    render(<OtherReply t={thread('ivan')} draft={draft} edited="First reply" onUse={onUse} />)
    expect(await screen.findByText(/this reply 60% · other reply 80% · no reply 10%/)).toBeTruthy()
    expect(screen.queryByText(/Probably no reply needed/)).toBeNull()
    fireEvent.click(screen.getByText('See other reply'))
    expect(screen.getByText('Second reply')).toBeTruthy()
    fireEvent.click(screen.getByText('Use this one'))
    expect(onUse).toHaveBeenCalledWith('Second reply')
    await waitFor(() => expect(stampChosen).toHaveBeenCalledWith('d1', 'B'))
  })
  it('offers to go back to the first reply once the other one is in the box', async () => {
    fetchAlternate.mockResolvedValue(alt())
    const onUse = vi.fn()
    render(<OtherReply t={thread('ivan')} draft={draft} edited="Second reply" onUse={onUse} />)
    fireEvent.click(await screen.findByText(/go back to the first one/))
    expect(onUse).toHaveBeenCalledWith('First reply')
    await waitFor(() => expect(stampChosen).toHaveBeenCalledWith('d1', null))
  })
  it('suggests leaving it at 70% and up', async () => {
    fetchAlternate.mockResolvedValue(alt(80))
    render(<OtherReply t={thread('ivan')} draft={draft} edited="First reply" onUse={vi.fn()} />)
    expect(await screen.findByText('Probably no reply needed (80%). Discard if you agree.')).toBeTruthy()
  })
  it('stays off on other seats and when there is no row', async () => {
    fetchAlternate.mockResolvedValue(alt())
    const { container } = render(<OtherReply t={thread('arch')} draft={draft} edited="First reply" onUse={vi.fn()} />)
    expect(fetchAlternate).not.toHaveBeenCalled()
    expect(container.innerHTML).toBe('')
    fetchAlternate.mockResolvedValue(null)
    const r2 = render(<OtherReply t={thread('ivan')} draft={draft} edited="First reply" onUse={vi.fn()} />)
    await waitFor(() => expect(fetchAlternate).toHaveBeenCalled())
    expect(r2.container.innerHTML).toBe('')
  })
})
