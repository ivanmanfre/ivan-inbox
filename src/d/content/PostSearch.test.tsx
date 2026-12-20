// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useState } from 'react'
import { PostSearch } from './PostSearch'
import type { ContentData } from './useContentData'

it('starts on the selected client, expands explicitly and reports incomplete results', () => {
  const seat = (id: string) => ({
    loadedAt: '2026-12-01', error: null,
    rows: [{ id, title: id, post_body: 'An example body', status: 'review' }],
  })
  const data = { seats: { ivan: seat('mine'), risedtc: seat('rise'), arch: seat('other'), swishdm: { ...seat('buffer'), error: 'failed' } }, refreshAll: vi.fn() } as unknown as ContentData
  const open = vi.fn()
  function View() {
    const [state, update] = useState({ query: '', all: false, limit: 30 })
    return <PostSearch data={data} lane="risedtc" state={state} update={update} open={open} />
  }
  render(<View />)
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Example' } })
  expect(screen.queryByText('mine')).toBeNull()
  expect(screen.queryByText('buffer')).toBeNull()
  fireEvent.click(screen.getByText('rise'))
  expect(open).toHaveBeenCalledWith('rise', 'risedtc', ['rise'])
  fireEvent.click(screen.getByText('All clients'))
  expect(screen.getByRole('alert').textContent).toContain('SwishDM')
  fireEvent.click(screen.getByText('Retry'))
  expect(data.refreshAll).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByText('buffer'))
  expect(open).toHaveBeenLastCalledWith('buffer', 'swishdm', expect.arrayContaining(['rise', 'mine', 'buffer']))
})
