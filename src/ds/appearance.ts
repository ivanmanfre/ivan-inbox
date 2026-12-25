/* ==========================================================================
   src/ds/appearance.ts — Standalone Web & PWA Studio Noir Dark / Daylight toggle.

   Native hosts (`html.brief-native`) own their own appearance:
     - IOS.app (Mac Catalyst / iOS) manages `html.inbox-native-dark` from Swift.
     - Daily Brief is light-only.
   Standalone desktop web & iPhone Home Screen PWA default to Studio Noir Dark
   so the web inbox matches the native IOS app out of the box, with a 1-click
   Dark / Light switch in the sidebar footer and Settings.
   ========================================================================== */
import { useSyncExternalStore } from 'react'
import { isBriefNative, isInboxNative } from './skin'

export type WebAppearance = 'dark' | 'light'

const KEY = 'inbox-appearance'
const DARK_CLASS = 'inbox-native-dark'
const subs = new Set<() => void>()

const nativeAppearance = () => isInboxNative() || isBriefNative()

export function readWebAppearance(): WebAppearance {
  if (nativeAppearance()) return document.documentElement.classList.contains(DARK_CLASS) ? 'dark' : 'light'
  try {
    return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

export function applyWebAppearance(mode: WebAppearance = readWebAppearance()): WebAppearance {
  if (typeof document === 'undefined') return mode
  delete document.documentElement.dataset.preAppearance
  if (nativeAppearance()) return readWebAppearance()
  const dark = mode === 'dark'
  document.documentElement.classList.toggle(DARK_CLASS, dark)
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta) {
    if (!meta.dataset.base) meta.dataset.base = meta.content
    meta.content = dark ? '#100F0D' : '#FAF9F7'
  }
  return mode
}

export function setWebAppearance(mode: WebAppearance): void {
  if (nativeAppearance()) return
  try { localStorage.setItem(KEY, mode) } catch { /* private mode */ }
  applyWebAppearance(mode)
  subs.forEach(fn => fn())
}

export function toggleWebAppearance(): WebAppearance {
  if (nativeAppearance()) return readWebAppearance()
  const next: WebAppearance = readWebAppearance() === 'dark' ? 'light' : 'dark'
  setWebAppearance(next)
  return next
}

function subscribe(fn: () => void): () => void {
  subs.add(fn)
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) {
      applyWebAppearance()
      fn()
    }
  }
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)
  return () => {
    subs.delete(fn)
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
  }
}

export function useWebAppearance() {
  const mode = useSyncExternalStore(subscribe, readWebAppearance, () => 'dark' as WebAppearance)
  return {
    mode,
    setMode: setWebAppearance,
    toggle: toggleWebAppearance,
  }
}
