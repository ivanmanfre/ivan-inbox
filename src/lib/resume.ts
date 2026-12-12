// One listener set for "the user came back to the app". A return fires visibilitychange and focus within
// milliseconds of each other, and every hook that listened to its own pair read twice. pageshow is not
// listened to: it also fires once on a normal first load, which would add a read to every cold open.
// onResume(fn) calls fn on the first of them and ignores the rest for RESUME_GAP_MS (leading edge: the
// first call is never delayed, so what is shown is as fresh as before). Each fn has its own clock.

export const RESUME_GAP_MS = 1000

const subs = new Map<symbol, { fn: () => void; last: number }>()

function fire() {
  const now = Date.now()
  for (const s of [...subs.values()]) {
    if (now - s.last < RESUME_GAP_MS) continue
    s.last = now
    s.fn()
  }
}
const onVisible = () => { if (document.visibilityState === 'visible') fire() }

function attach() {
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('focus', fire)
}
function detach() {
  document.removeEventListener('visibilitychange', onVisible)
  window.removeEventListener('focus', fire)
}

/** Run fn when the app is returned to. Returns the unsubscribe. */
export function onResume(fn: () => void): () => void {
  const id = Symbol('resume')
  if (subs.size === 0) attach()
  subs.set(id, { fn, last: -Infinity })
  return () => {
    if (!subs.delete(id)) return
    if (subs.size === 0) detach()
  }
}
