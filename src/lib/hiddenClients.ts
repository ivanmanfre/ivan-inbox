// CLIENTS HIDDEN FROM THE UI. ARCH churned 2026-12-08, so it is no longer a selectable seat, lane or nav entry
// and has no per-lane dashboard. Its LinkedIn DM lane still syncs: the unified inbox data is NEVER filtered by this
// list, only the lists the operator picks from. A hidden client's DMs chip comes back on its own while one of its
// conversations needs a reply (src/d/dms/index.tsx), so a late reply is still reachable.
// TO RESTORE ARCH: change this to `[]` (one value, nothing else to touch).
export const HIDDEN_CLIENTS: readonly string[] = ['arch']

export const isHiddenClient = (id: string | null | undefined): boolean => HIDDEN_CLIENTS.includes((id ?? '').trim().toLowerCase())

/** Drop hidden clients from a list the operator selects from. Never use this on row data. */
export const visibleOnly = <T,>(items: readonly T[], idOf: (x: T) => string = x => String(x)): T[] => items.filter(x => !isHiddenClient(idOf(x)))
