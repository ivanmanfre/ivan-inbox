// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Popover, PopoverItem } from './Popover'
import { Sheet } from './Sheet'

afterEach(() => cleanup())

describe('Popover', () => {
  it('leaves transformOrigin to CSS by default and honors explicit origin or style', () => {
    const { rerender } = render(
      <Popover open label="Menu">
        <PopoverItem>Open</PopoverItem>
      </Popover>,
    )
    const menu = screen.getByRole('menu', { name: 'Menu' })
    expect(menu.style.transformOrigin).toBe('')

    rerender(
      <Popover open label="Menu" origin="top right">
        <PopoverItem>Open</PopoverItem>
      </Popover>,
    )
    expect(screen.getByRole('menu', { name: 'Menu' }).style.transformOrigin).toBe('top right')

    rerender(
      <Popover open label="Menu" origin="top right" style={{ transformOrigin: 'bottom center' }}>
        <PopoverItem>Open</PopoverItem>
      </Popover>,
    )
    expect(screen.getByRole('menu', { name: 'Menu' }).style.transformOrigin).toBe('bottom center')
  })
})

describe('Sheet', () => {
  it('renders dialog and closes when scrim is clicked', () => {
    const onClose = vi.fn()
    const { container } = render(
      <Sheet open onClose={onClose} title="Filters">
        <div>Body</div>
      </Sheet>,
    )
    expect(screen.getByRole('dialog', { name: 'Filters' })).toBeTruthy()
    const scrim = container.querySelector('.ds-scrim') as HTMLElement
    expect(scrim).toBeTruthy()
    scrim.click()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
