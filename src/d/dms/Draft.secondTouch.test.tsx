// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Draft } from './Draft'
import { origin } from './DraftWhy'
import { drafted, NOW, threads } from './fixtures'

afterEach(cleanup)

const LINE = 'Reopened the scan 5 days after delivery. Held, nothing sent.'
function show(ai_model: string, second_touch: Record<string, unknown> | null) {
  const rows = drafted('st-1', { client_id: 'ivan' })
  Object.assign(rows[2], { ai_model, draft_evidence: second_touch ? { second_touch } : null })
  const [thread] = threads(rows)
  render(<Draft t={thread} edits={{ main: thread.draft!.message_text, email: null, companion: null }}
    setEdits={() => {}} save="idle" onBlur={() => {}} onRetrySave={() => {}} now={NOW} onRetry={() => {}} v4 />)
}

it.each([
  ['ivan_scan_reopen_followup_v1', 'scan_reopen', 'Scan reopened · AI follow-up'],
  ['ivan_second_resource_followup_v1', 'second_resource', 'New page offer · AI follow-up'],
  ['ivan_second_resource_link_v1', 'second_resource_link', 'Page link · AI reply'],
])('%s shows its title and the hold line', (model, kind, title) => {
  show(model, { v: 1, kind, hold_line: LINE })
  expect(screen.getByText(new RegExp(title))).toBeVisible()
  expect(screen.getByText(LINE)).toBeVisible()
})

it('a normal draft shows no strip and the old title', () => {
  show('rise_reply_draft_v1', null)
  expect(screen.getByText(/AI draft/)).toBeVisible()
  expect(screen.queryByText(LINE)).toBeNull()
  expect(document.querySelector('.dx-strips')).toBeNull()
})

it('missing data falls through to the old title', () => {
  show('ivan_scan_reopen_followup_v1', null)
  expect(screen.getByText(/AI follow-up/)).toBeVisible()
  expect(screen.queryByText(/Scan reopened/)).toBeNull()
})

it('renders the page link only for the allowed url shape', () => {
  show('ivan_second_resource_link_v1', { kind: 'second_resource_link', hold_line: LINE, asset_url: 'https://inboundonsteroids.com/scan/acme-co' })
  const a = screen.getByRole('link', { name: 'Open the page' })
  expect(a).toHaveAttribute('href', 'https://inboundonsteroids.com/scan/acme-co')
  expect(a).toHaveAttribute('target', '_blank')
  expect(a).toHaveAttribute('rel', 'noopener noreferrer')
})

it('does not render a link for another url shape', () => {
  show('ivan_second_resource_link_v1', { kind: 'second_resource_link', hold_line: LINE, asset_url: 'https://example.com/scan/acme-co' })
  expect(screen.queryByRole('link', { name: 'Open the page' })).toBeNull()
})

it('names the writer in the why foot', () => {
  const base = drafted('o', { client_id: 'ivan' })[2]
  expect(origin({ ...base, ai_model: 'ivan_scan_reopen_followup_v1' })).toBe('the scan-reopen follow-up')
  expect(origin({ ...base, ai_model: 'ivan_second_resource_followup_v1' })).toBe('the second-page follow-up')
  expect(origin({ ...base, ai_model: 'ivan_second_resource_link_v1' })).toBe('the second-page follow-up')
  expect(origin({ ...base, ai_model: 'content_system_followup_v1' })).toBe('the follow-up drafter')
})
