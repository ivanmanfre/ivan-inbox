import { inboxAssuranceMatches, requireInboxAssurance } from './inbox-assurance.ts'

const account = { id: 'account', factors: [{ status: 'verified' }] }
const response = { data: { user: account }, error: null }
function fixture(aal: string, sub = account.id, role = 'authenticated') {
  const body = btoa(JSON.stringify({ aal, sub, role })).replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_')
  return 'head.' + body + '.fixture'
}

Deno.test('an Auth success alone cannot enter owner handlers after enrollment', () => {
  for (const token of ['', 'anonymous', 'x.!.y', 'x.e30.y', fixture('aal1'), fixture('aal2', 'another'),
    fixture('aal2', 'account', 'anon'), fixture('aal0')]) {
    const denied = requireInboxAssurance(response, token)
    if (denied.data.user || denied.error?.status !== 403) throw Error('unverified login admitted')
    if (inboxAssuranceMatches(account, 'Bearer ' + token)) throw Error('unverified header admitted')
  }
})
Deno.test('a verified owner keeps the same auth result, including when a Bearer prefix is supplied', () => {
  for (const prefix of ['', 'Bearer ', 'bearer ']) {
    if (requireInboxAssurance(response, prefix + fixture('aal2')) !== response) throw Error('lost verified owner')
  }
})
Deno.test('an interrupted setup does not lock anyone out, and an auth failure is never upgraded', () => {
  for (const user of [{ id: 'account' }, { id: 'account', factors: [] },
    { id: 'account', factors: [{ status: 'unverified' }] }]) {
    const result = { data: { user }, error: null }
    if (requireInboxAssurance(result, fixture('aal1')) !== result) throw Error('unverified factor enforced early')
  }
  const rejected = { data: { user: null }, error: { status: 401 } }
  if (requireInboxAssurance(rejected, fixture('aal2')) !== rejected) throw Error('failed Auth result changed')
  if (inboxAssuranceMatches({ id: 'account', factors: 'corrupt' }, fixture('aal1'))) throw Error('bad factors admitted')
})
