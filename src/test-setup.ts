// supabase-js's realtime client requires a global WebSocket constructor at
// createClient() time. Node 20 (used by this test runner) has no native
// WebSocket, so importing anything that transitively imports src/lib/supabase.ts
// throws before any test code runs. Unit tests here never open a socket, so a
// minimal stub is enough to let module import succeed.
if (typeof globalThis.WebSocket === 'undefined') {
  globalThis.WebSocket = class {} as unknown as typeof WebSocket
}

// No unit test reaches the network. A real lookup of the placeholder host can answer after the test page is gone, and React then
// fails the whole run with "window is not defined". Fail at once instead; a test that needs an answer stubs fetch itself.
globalThis.fetch = () => Promise.reject(new TypeError('fetch failed'))

// Draft cards fetch a read-only history RPC on mount (src/lib/replyHistory.ts); unit tests never hit the network.
import { vi } from 'vitest'
vi.mock('./lib/replyHistory', async orig => ({ ...(await orig<typeof import('./lib/replyHistory')>()), fetchReplyHistory: vi.fn(async () => null) }))
// The Content page reads the posts going out next on mount (src/lib/contentNext.ts); unit tests never hit the network.
vi.mock('./lib/contentNext', async orig => ({ ...(await orig<typeof import('./lib/contentNext')>()), readNextPosts: vi.fn(async () => []) }))
// The suite exercises every client's surfaces, so the shipped HIDDEN_CLIENTS (ARCH, churned 2026-12-08) is switched
// off here: those tests stay the proof that restoring a client is a one-value change. src/lib/hiddenClients.test.ts
// un-mocks this and covers the shipped list.
vi.mock('./lib/hiddenClients', () => ({ HIDDEN_CLIENTS: [], isHiddenClient: () => false, visibleOnly: <T,>(items: readonly T[]) => [...items] }))
