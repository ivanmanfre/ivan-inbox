import { beforeEach, describe, expect, it, vi } from 'vitest'

const sent: unknown[] = []
vi.mock('./push-send.ts', () => ({ sendPush: async (_db: unknown, payload: unknown) => {
  sent.push(payload); return { subs: 1, results: ['sent'] }
} }))

const { notify, validateNotify, pushDefault } = await import('./notify.ts')
const { fallbackIncidentKey } = await import('./notification-lifecycle.ts')

function db(created: boolean, rangBefore: unknown[] = []) {
  const updates: unknown[] = []
  // The cooldown lookup is a select chain that resolves to `rangBefore`.
  const lookup: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'neq', 'not', 'gt', 'is', 'limit']) lookup[m] = () => lookup
  lookup.then = (ok: (v: unknown) => unknown) => ok({ data: rangBefore, error: null })
  // The muted-clients setting is read as one row: no client is muted here.
  lookup.maybeSingle = async () => ({ data: null, error: null })
  const client = {
    rpc: vi.fn(async () => ({ data: [{ id: '11111111-1111-4111-8111-111111111111', created, expires_at: '2026-09-28T12:00:00Z' }], error: null })),
    from: () => ({ ...lookup, update: (payload: unknown) => {
      updates.push(payload)
      return { eq: async () => ({ error: null }) }
    } }),
  }
  return { client, updates }
}

beforeEach(() => { sent.length = 0 })

describe('notify transient workflow claim', () => {
  it('uses the atomic claim as the only push gate and sends canonical ID', async () => {
    const a = db(true)
    const input = { family: 'send_failed_alert', source: 'wa-relay:siEM4bDSfevuVCII', tenant: 'rise',
      incident_key: 'rise:siEM4bDSfevuVCII:hubspot:config_read_failed:attention',
      severity: 'attention', title: 'HubSpot read failed', group_key: 'workflow' }
    const first = await notify(a.client as never, input)
    expect(first.pushed).toBe(true)
    expect(a.client.rpc).toHaveBeenCalledWith('claim_inbox_workflow_notification', expect.objectContaining({
      p_alert: expect.objectContaining({ incident_key: input.incident_key }),
    }))
    expect(sent[0]).toMatchObject({ notificationId: first.id, tag: first.id, family: 'send_failed_alert' })
    const b = db(false)
    const repeat = await notify(b.client as never, input)
    expect(repeat).toMatchObject({ id: first.id, deduped: true, pushed: false })
    expect(sent).toHaveLength(1)
  })

  it('stores generic workflow errors but suppresses even an explicit phone push', async () => {
    const a = db(true)
    const out = await notify(a.client as never, { family: 'system_infra_alarm', severity: 'error',
      title: '⚠️ Workflow Error', source: 'wa-relay:error-handler', push: true })
    expect(out).toMatchObject({ id: '11111111-1111-4111-8111-111111111111', pushed: false, deduped: false })
    expect(a.client.rpc).toHaveBeenCalledOnce()
    expect(sent).toHaveLength(0)
  })

  it.each(['send_failed_alert', 'lane_supply_alarm'])('still pushes the business-impact family %s', async family => {
    const a = db(true)
    const out = await notify(a.client as never, { family, severity: 'error', title: 'Prospect outreach blocked' })
    expect(out.pushed).toBe(true)
    expect(sent).toHaveLength(1)
  })

  it('stores but does not ring the same alert again inside the cooldown', async () => {
    const a = db(true, [{ id: '22222222-2222-4222-8222-222222222222' }])
    const out = await notify(a.client as never, { family: 'lane_supply_alarm', source: 'runner', severity: 'error',
      title: 'rise-warm-engager failed on the runner', body: 'Run 20261006T102300Z-d4afdd ended error (exit 1)' })
    expect(out).toMatchObject({ id: '11111111-1111-4111-8111-111111111111', pushed: false, deduped: false })
    expect(sent).toHaveLength(0)
  })

  it('retains booking and Claude policy and rejects malformed explicit keys', () => {
    expect(pushDefault('booking_notice', 'attention')).toBe(true)
    expect(pushDefault('claude_turn', 'info')).toBe(true)
    expect(validateNotify({ family: 'booking_notice', title: 'Booked' }).incident_key).toBeNull()
    expect(() => validateNotify({ family: 'system_infra_alarm', title: 'Failed' })).not.toThrow()
    expect(() => validateNotify({ family: 'system_infra_alarm', title: 'Failed', incident_key: 'workflow-only' })).toThrow()
  })

  it('rings for the plan_ready alert (family content_plan) and still obeys a muted family', () => {
    expect(pushDefault('content_plan', 'info')).toBe(true)
    expect(pushDefault('content_plan', 'attention')).toBe(true)
    // The default stays off for the families Ivan muted on 10-07.
    expect(pushDefault('outreach_engine_ops', 'info')).toBe(false)
    expect(pushDefault('system_watchdog_digest', 'info')).toBe(false)
  })

  it('rings for the day\'s post card (family content_card) by default', () => {
    expect(pushDefault('content_card', 'info')).toBe(true)
    expect(validateNotify({ family: 'content_card', title: 'Kraków taught me one thing about pricing.', url: './#exp/d/content/today' }).url).toBe('./#exp/d/content/today')
  })

  it('rings for his results (families content_result and prospect_engaged) by default, with the urls the SQL writes', () => {
    expect(pushDefault('content_result', 'info')).toBe(true)
    expect(pushDefault('prospect_engaged', 'info')).toBe(true)
    expect(validateNotify({ family: 'content_result', title: 'Your post passed 1,650 views', url: './#exp/d/content/results?lane=ivan' }).url).toBe('./#exp/d/content/results?lane=ivan')
    expect(validateNotify({ family: 'prospect_engaged', title: 'Jo Kaminska reacted to your post', url: './#exp/d/dms?thread=00000000-0000-4000-8000-000000000001' }).url).toMatch(/^\.\/#exp\/d\/dms\?thread=/)
    expect(validateNotify({ family: 'prospect_engaged', title: 'Jo Kaminska reacted to your post', url: 'https://www.linkedin.com/in/jokaminsky' }).url).toBe('https://www.linkedin.com/in/jokaminsky')
  })

  it('a plan_ready row is stored and rings (push true, url kept); a repeat inside the window folds without ringing', async () => {
    const id = '33333333-3333-4333-8333-333333333333'
    let existing: unknown = null
    const inserted: unknown[] = []
    const q: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'neq', 'not', 'gt', 'is', 'order', 'limit']) q[m] = () => q
    q.maybeSingle = async () => ({ data: existing, error: null })
    const client = { from: () => ({ ...q,
      insert: (row: unknown) => { inserted.push(row); existing = { id, count: 1, read_at: null, group_key: null }
        return { select: () => ({ single: async () => ({ data: { id }, error: null }) }) } },
      update: () => ({ eq: async () => ({ error: null }) }),
    }) }
    const alert = {
      family: 'content_plan', source: 'content-plan', severity: 'info',
      dedupe_key: 'plan-ready:risedtc:2026-10-26', title: 'Rise · week of 26 Oct is ready',
      body: '5 posts written and checked. They wait for your OK.', url: './#exp/d/content/plan?lane=risedtc',
      media: { kind: 'plan_ready', account: 'risedtc', week: '2026-10-26' }, push: true,
    }
    const first = await notify(client as never, alert)
    expect(first).toMatchObject({ id, pushed: true, deduped: false })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ url: './#exp/d/content/plan?lane=risedtc', family: 'content_plan' })
    const again = await notify(client as never, alert)
    expect(again).toMatchObject({ id, pushed: false, deduped: true })
    expect(sent).toHaveLength(1)
    expect(inserted).toHaveLength(1)
  })

  it('ignores run/count changes but keeps distinct failure conditions and HTTP codes', async () => {
    const base = { family: 'system_infra_alarm', source: 'workflow-a', tenant: 'rise', severity: 'error' }
    const one = await fallbackIncidentKey({ ...base, title: '3 sends failed', body: 'Node: Dispatch, exec 100 at 2026-09-28' })
    const repeat = await fallbackIncidentKey({ ...base, title: '5 sends failed', body: 'Node: Dispatch, exec 101 at 2026-09-29' })
    const otherNode = await fallbackIncidentKey({ ...base, title: '5 sends failed', body: 'Node: Authenticate, exec 101 at 2026-09-29' })
    const http = await fallbackIncidentKey({ ...base, title: '5 sends failed', body: 'Node: Dispatch, HTTP 403, exec 101 at 2026-09-29' })
    expect(one).toBe(repeat)
    expect(otherNode).not.toBe(one)
    expect(http).not.toBe(one)
    const measured1 = await fallbackIncidentKey({ ...base, title: 'Lane under floor', body: 'sends 18, leads 7, slots 2; floor 20' })
    const measured2 = await fallbackIncidentKey({ ...base, title: 'Lane under floor', body: 'sends 15, leads 6, slots 1; floor 20' })
    const raisedFloor = await fallbackIncidentKey({ ...base, title: 'Lane under floor', body: 'sends 15, leads 6, slots 1; floor 30' })
    const status429 = await fallbackIncidentKey({ ...base, title: 'HubSpot failed', body: 'HTTP 429' })
    const status500 = await fallbackIncidentKey({ ...base, title: 'HubSpot failed', body: 'HTTP 500' })
    expect(measured1).toBe(measured2)
    expect(raisedFloor).not.toBe(measured1)
    expect(status429).not.toBe(status500)
  })

  it('normalizes measured leads and percentages but preserves a changed floor with its unit', async () => {
    const base = { family: 'lane_supply_alarm', source: 'workflow-a', tenant: 'rise', severity: 'attention', title: 'Lane below floor' }
    const a = await fallbackIncidentKey({ ...base, body: '12 leads, 8%; under floor 20 leads' })
    const b = await fallbackIncidentKey({ ...base, body: '15 leads, 11%; under floor 20 leads' })
    const c = await fallbackIncidentKey({ ...base, body: '12 leads, 8%; under floor 30 leads' })
    expect(a).toBe(b)
    expect(c).not.toBe(a)
  })

  it.each(['floor is', 'minimum', 'required', 'target of', 'threshold:', 'limit >=', 'min at'])(
    'protects an explicit %s threshold through measured-count normalization', async (phrase) => {
      const base = { family: 'lane_supply_alarm', source: 'workflow-a', tenant: 'rise', severity: 'attention', title: 'Lane below floor' }
      const a = await fallbackIncidentKey({ ...base, body: `12 leads, 8%; ${phrase} 20 leads` })
      const b = await fallbackIncidentKey({ ...base, body: `15 leads, 11%; ${phrase} 20 leads` })
      const c = await fallbackIncidentKey({ ...base, body: `12 leads, 8%; ${phrase} 30 leads` })
      expect(a).toBe(b)
      expect(c).not.toBe(a)
    },
  )
})
