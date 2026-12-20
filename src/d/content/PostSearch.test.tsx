// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useState } from 'react'
import { PostSearch } from './PostSearch'
import type { ContentData } from './useContentData'

vi.unmock('../../lib/hiddenClients')

it('starts on the selected client, expands explicitly and reports incomplete results', () => {
  const seat = (id: string, client_id: string | null) => ({
    loadedAt: '2026-12-01', error: null,
    rows: [{ id, client_id, title: id, post_body: 'An example body', status: 'review' }],
  })
  const data = { seats: { ivan: seat('mine', null), risedtc: seat('rise', 'risedtc'), arch: seat('other', 'arch'), swishdm: { ...seat('buffer', 'swishdm'), error: 'failed' } }, refreshAll: vi.fn() } as unknown as ContentData
  data.seats.risedtc.rows.push({ ...data.seats.risedtc.rows[0], id: 'bad', title: 'Wrong seat', client_id: 'swishdm' })
  const open = vi.fn()
  function View() {
    const [state, update] = useState({ query: '', all: false, limit: 30 })
    return <PostSearch data={data} lane="risedtc" day="2026-12-01" state={state} update={update} open={open} />
  }
  render(<View />)
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Example' } })
  expect(screen.getByRole('link').getAttribute('href')).toContain('lane=risedtc&day=2026-12-01&view=posts')
  expect(screen.queryByText('Wrong seat')).toBeNull()
  expect(screen.queryByText('mine')).toBeNull()
  expect(screen.queryByText('buffer')).toBeNull()
  fireEvent.click(screen.getByText('rise'))
  expect(open).toHaveBeenCalledWith('rise', 'risedtc', new Map([['rise', 'risedtc']]))
  fireEvent.click(screen.getByText('All clients'))
  expect(screen.queryByText('other')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('SwishDM')
  fireEvent.click(screen.getByText('Retry'))
  expect(data.refreshAll).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByText('buffer'))
  expect(open).toHaveBeenLastCalledWith('buffer', 'swishdm', new Map([['mine', 'ivan'], ['rise', 'risedtc'], ['buffer', 'swishdm']]))
})
