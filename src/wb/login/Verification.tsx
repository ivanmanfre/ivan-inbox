import { useState } from 'react'
import { Button, Input } from '../../ds'
import { ownerClaims, verificationCode, type OwnerStatus } from '../../lib/ownerAssurance'
import { supabase } from '../../lib/supabase'
import './login.css'

export default function Verification({ status, login, retry }: {
  status: OwnerStatus; login: string | undefined; retry: () => void
}) {
  const [choice, setChoice] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const choices = status.kind === 'challenge' ? status.choices : []
  const factorId = choices.find(f => f.id === choice)?.id ?? choices[0]?.id
  const digits = verificationCode(code)
  async function verify() {
    if (busy || !digits || !factorId || !login) return
    setBusy(true)
    setError('')
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session || ownerClaims(session)?.login !== login) throw new Error()
      const result = await supabase.auth.mfa.challengeAndVerify({ factorId, code: digits })
      if (result.error) throw result.error
      // The SDK's auth-state event owns admission to the app.
    } catch {
      setError('Couldn’t verify. Check your connection and try the next code.')
      setCode('')
    } finally { setBusy(false) }
  }
  async function cancel() {
    setBusy(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (session && ownerClaims(session)?.login !== login) {
        setError('The login changed in another window. Reload to continue.')
        return
      }
      const { error } = await supabase.auth.signOut({ scope: 'local' })
      if (error) throw error
    } catch { setError('Couldn’t sign out. Check your connection and try again.') }
    finally { setBusy(false) }
  }
  return <div className="a-login ds-body">
    <div className="a-login-plate">
      <h1 className="ds-t-page">Verify this sign-in</h1>
      {status.kind === 'challenge' ? <>
        <p>Use the six-digit Inbox code from Passwords.</p>
        {choices.length > 1 && <select aria-label="Authenticator" value={factorId} onChange={e => setChoice(e.target.value)}>
          {choices.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>}
        <Input label="Verification code" value={code} inputMode="numeric" autoComplete="one-time-code" mono
          onChange={e => setCode(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void verify() }} />
        <Button variant="primary" block disabled={busy || !digits} busy={busy} onClick={() => void verify()}>Verify</Button>
      </> : status.kind === 'unsupported' ? <p>This account needs a different authenticator. Contact your administrator.</p>
        : status.kind === 'check' ? <p role="status">Checking sign-in…</p>
        : <><p>Couldn’t check your sign-in.</p><Button block disabled={busy} onClick={retry}>Try again</Button></>}
      {error && <p role="alert" className="a-login-err ds-t-meta">{error}</p>}
      <Button variant="quiet" block disabled={busy} onClick={() => void cancel()}>Back to sign-in</Button>
    </div>
  </div>
}
