// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { renderInFrame } from '../../test-utils'
import type { OpsDraft } from '../../../lib/ops'
import { CardV4 } from './Card'
vi.mock('../../../lib/ops', async orig => ({ ...await orig<typeof import('../../../lib/ops')>(), approveOpsDraft: vi.fn(async () => {}), discardOpsDraft: vi.fn(async () => {}) }))
// Invented fixture: no real client data in this public repo.
const IMG = 'https://example.supabase.co/storage/v1/object/public/ig-slides/acme/calls-chart/2026-01/slide-01.png'
const row = (context: Record<string, unknown>): OpsDraft => ({ id: 'c1', kind: 'calls_chart', client_id: 'acme', body: 'Calls booked, through January', context, created_at: new Date().toISOString(), slack_channel: 'C000TEST', approved_at: null, sent_at: null, send_blocked_reason: null })
afterEach(cleanup)
describe('calls_chart card', () => {
  it('shows the image that posts, the month, the internal note, and the Slack text in the editor', () => {
    renderInFrame(<div className="op4"><CardV4 d={row({ image_url: IMG, month: '2026-01', internal_note: 'Client lane paused, check before sending.' })} refresh={() => {}} layout="desktop" pos="card 1 of 1" /></div>)
    const img = document.querySelector('img.op-chart') as HTMLImageElement | null
    expect(img?.getAttribute('src')).toBe(IMG)
    expect(document.body.textContent).toContain('Booked calls, 2026-01')
    expect(document.body.textContent).toContain('Client lane paused, check before sending.')
    expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Calls booked, through January')
    expect(document.querySelector('.op-kp')?.textContent).toContain('Approve & send')
  })
  it('draws no image when the card carries none', () => {
    renderInFrame(<div className="op4"><CardV4 d={row({ month: '2026-01' })} refresh={() => {}} layout="desktop" pos="card 1 of 1" /></div>)
    expect(document.querySelector('img.op-chart')).toBeNull()
  })
})
