// inbox-member: the restricted member gateway (contract: member mode v1, section 3).
//
// This file only wires the live implementations into the handler. All route logic lives in handler.ts and is
// tested in gateway_test.ts against an injected data layer (see gate.sh). Nothing here deploys itself:
// verify_jwt = false is set in supabase/config.toml because the bearer is an opaque member token, never a
// Supabase JWT; the handler authenticates every route but enrol itself.

import { createHandler } from './handler.ts'
import { liveData, liveLog, liveNotifier, liveProxy, serviceClient } from './live.ts'

// The helper's playbook ships next to this file (same text as docs/member/playbook.md).
const playbook = await Deno.readTextFile(new URL('./playbook.md', import.meta.url)).catch(() => '')

let handler: ((req: Request) => Promise<Response>) | null = null

function build(): (req: Request) => Promise<Response> {
  const db = serviceClient()
  return createHandler({
    db: liveData(db),
    proxy: liveProxy(),
    notify: liveNotifier(db),
    now: () => new Date(),
    random: (n) => crypto.getRandomValues(new Uint8Array(n)),
    playbook,
    model: Deno.env.get('INBOX_MEMBER_MODEL') || 'claude-sonnet-5-5',
    // serviceClient() above already refused to build without the service key.
    ipSecret: `inbox-member-ip-v1|${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''}`,
    log: liveLog,
  })
}

Deno.serve(async (req) => {
  try {
    handler ??= build()
  } catch {
    liveLog('not_configured', {})
    return new Response('{"error":"internal"}', {
      status: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    })
  }
  return handler(req)
})
