// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Resource } from '../../../lib/styles'
import { MagnetsV2 } from './MagnetsV2'

const row = (id: string, status: string, updated_at: string, resource_url: string | null): Resource => ({
  id, status, topic: id, updated_at, resource_url, format: 'PDF', landing_url: null, landing_slug: null, cover_url: null,
})
vi.mock('../../../hooks/useContent', () => ({
  useResources: () => ({ loading: false, rows: [
    row('Recent', 'review', '2026-12-19', null),
    row('Failed', 'error', '2026-12-16', null),
    row('Older', 'review', '2026-07-01', 'https://example.test/guide.pdf'),
  ] }),
}))
afterEach(cleanup)

it('offers the failure and oldest review first and keeps cover and asset states independent', () => {
  render(<MagnetsV2 lane="ivan" setLane={() => {}} phone magnet={null} clearMagnet={() => {}} />)
  const priority = within(screen.getByRole('region', { name: 'Review first' })).getAllByRole('button')
  expect(priority[0].textContent).toContain('Generation failed')
  expect(priority[1].textContent).toContain('Older')
  expect(screen.getByLabelText('Open Older').textContent).toContain('Title only')
  expect(screen.getByLabelText('Open Older').textContent).not.toContain('No file linked')
  expect(screen.getByLabelText('Open Recent').textContent).toContain('No file linked')
})
