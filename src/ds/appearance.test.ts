// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { applyWebAppearance, readWebAppearance, setWebAppearance, toggleWebAppearance } from './appearance'

afterEach(() => {
  localStorage.clear()
  document.documentElement.classList.remove('inbox-native-dark', 'brief-native', 'inbox-native-ios')
})

describe('web Studio Noir appearance', () => {
  it('defaults to Studio Noir dark mode on standalone web and updates theme-color', () => {
    const meta = document.createElement('meta')
    meta.name = 'theme-color'
    meta.content = '#000000'
    document.head.appendChild(meta)
    try {
      expect(readWebAppearance()).toBe('dark')
      applyWebAppearance()
      expect(document.documentElement.classList.contains('inbox-native-dark')).toBe(true)
      expect(meta.content).toBe('#100F0D')

      toggleWebAppearance()
      expect(readWebAppearance()).toBe('light')
      expect(document.documentElement.classList.contains('inbox-native-dark')).toBe(false)
      expect(meta.content).toBe('#FAF9F7')
    } finally {
      meta.remove()
    }
  })

  it('follows iPhone appearance changes without altering the web preference or opting into desktop layout', () => {
    const html = document.documentElement
    html.classList.add('inbox-native-ios')
    localStorage.setItem('inbox-appearance', 'dark')
    expect(applyWebAppearance()).toBe('light')
    expect(html.classList.contains('inbox-native-dark')).toBe(false)
    expect(html.classList.contains('brief-native')).toBe(false)
    html.classList.add('inbox-native-dark')
    setWebAppearance('light')
    expect(readWebAppearance()).toBe('dark')
    expect(localStorage.getItem('inbox-appearance')).toBe('dark')
  })

  it('leaves native brief-native hosts untouched', () => {
    document.documentElement.classList.add('brief-native')
    setWebAppearance('dark')
    expect(document.documentElement.classList.contains('inbox-native-dark')).toBe(false)
  })
})
