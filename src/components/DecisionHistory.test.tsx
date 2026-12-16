// @vitest-environment jsdom
import { fireEvent, render, screen, cleanup, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DecisionHistory } from './DecisionHistory'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../lib/supabase', () => ({ supabase: { rpc } }))
afterEach(() => { cleanup(); rpc.mockReset() })
const id = '02222222-3333-4444-8555-aaaaaaaabbbb'
const entry = { at: '2026-12-16T08:13:52Z', decision: 'Fit scored', reason: 'Founder of the agency',
  evidence: { score: 0, prompt: 'HIDDEN', query: 'brand_agency CEO', post: 'https://linkedin.com.fake/posts/a' } }

it('reads only on demand and shows allowlisted evidence and zero scores', async () => {
  rpc.mockReturnValue({abortSignal: async () => ({ data:[entry] })})
  render(<DecisionHistory surface="prospect" client="ivan" id={id} />)
  expect(rpc).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Decision history'))
  expect(await screen.findByText(entry.reason)).toBeTruthy()
  expect(rpc).toHaveBeenCalledWith('inbox_decision_history',{p_client:'ivan',p_surface:'prospect',p_subject:id})
  expect(screen.queryByText('HIDDEN')).toBeNull()
  expect(screen.getByText(entry.evidence.query)).toBeTruthy()
  expect(screen.getByText('0')).toBeTruthy()
  expect(screen.queryByRole('link')).toBeNull()
})
it('keeps transport failures separate from missing history and supports retry', async () => {
  rpc.mockReturnValueOnce({abortSignal:async()=>({error:'private'})}).mockReturnValueOnce({abortSignal:async()=>({data:[]})})
  render(<DecisionHistory surface="intent" client="swishdm" id={id} />)
  fireEvent.click(screen.getByText('Decision history'))
  fireEvent.click(await screen.findByText('Try again'))
  expect(await screen.findByText(/No saved history/)).toBeTruthy()
  expect(screen.queryByText('private')).toBeNull()
})
it('aborts on account change and never displays the last account’s results', async () => {
  let signal: AbortSignal | undefined
  rpc.mockReturnValue({abortSignal:(s:AbortSignal)=>{signal=s;return new Promise(()=>{})}})
  const v=render(<DecisionHistory surface="idea" client="arch" id={id} />)
  fireEvent.click(screen.getByText('Decision history'))
  await waitFor(()=>expect(signal).toBeTruthy())
  v.rerender(<DecisionHistory surface="idea" client="ivan" id={id} />)
  expect(signal?.aborted).toBe(true)
  expect(v.container.querySelector('details')?.open).toBe(false)
})
it('explains a saved screening code even when there was no free-text rationale', async () => {
  const screened = {...entry,decision:'Screened',reason:null,evidence:{screen:'exec_nonowner'}}
  rpc.mockReturnValue({abortSignal:async()=>({data:[screened]})})
  render(<DecisionHistory surface="prospect" client="ivan" id={id} />)
  fireEvent.click(screen.getByText('Decision history'))
  expect(await screen.findByText(/no sign of ownership/)).toBeTruthy()
  expect(screen.queryByText(/without a separate reason/)).toBeNull()
})
it('identifies a fixed campaign rule and keeps unknown versions and actual reasons separate', async () => {
  const draft = {...entry,decision:'Outbound message prepared',reason:null,evidence:{version:'rise_dm1_comp_engager_v3'}}
  rpc.mockReturnValue({abortSignal:async()=>({data:[draft,{...draft,reason:'They asked for a scan'},
    {...draft,evidence:{version:'rise_dm1_comp_engager_v4'}}]})})
  render(<DecisionHistory surface="draft" client="risedtc" id={id} />)
  fireEvent.click(screen.getByText('Decision history'))
  expect(await screen.findByText('Campaign rule')).toBeTruthy()
  expect(screen.getByText(/same first scan offer/)).toBeTruthy()
  expect(screen.getByText('They asked for a scan')).toBeTruthy()
  expect(screen.getByText(/without a separate reason/)).toBeTruthy()
})
