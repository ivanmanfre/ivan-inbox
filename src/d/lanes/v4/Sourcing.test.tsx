// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Sourcing, SourcingRows, type Summary } from './Sourcing'
import { supabase } from '../../../lib/supabase'
vi.mock('../../../lib/supabase', () => ({ supabase: {rpc:vi.fn()} }))
afterEach(cleanup)
const now=Date.now()
const row:Summary={
 client:'risedtc', at:new Date(now).toISOString(), next:new Date(now+300000).toISOString(),
 expires:new Date(now+660000).toISOString(),mode:'observation',action:'drain',reason:'Screen pending leads',
 sent:156,goal:240,ceiling:240,warning:true,need:48,gap:48,stock:{warm:0,backups:34,pending:27},
 sources:{Posts:120,Backups:24,Partners:12},quality:[],quality_at:new Date().toISOString(),
 seats:[{seat:'risedtc',enabled:true,sent:156,goal:240,ceiling:240,needed_today:0}],
 spend:{day:23.4,held:9.3,old:23,week:179,month:740},daily:30,weekly:230,monthly:1000
}
it('defaults to collapsed, keeps backup count out of warm stock and opens costs',()=>{
 const onSpend=vi.fn()
 const {container}=render(<SourcingRows rows={[row]} now={now} failed={false} onSpend={onSpend}/>)
 expect(container.querySelector('details')?.open).toBe(false)
 fireEvent.click(screen.getByText('Sourcing'))
 expect(screen.getByText('0 / 48')).toBeTruthy()
 expect(screen.getByText(/Backups 34/)).toBeTruthy()
 fireEvent.click(screen.getByText(/Spend & Cost/))
 expect(onSpend).toHaveBeenCalledOnce()
})
it('suppresses expired figures',()=>{
 render(<SourcingRows rows={[row]} now={now+700000} failed={false}/>)
 expect(screen.queryByText('156 / 240')).toBeNull()
 expect(screen.getByText(/unavailable or stale/)).toBeTruthy()
})
it('shows only the chosen group, including after switching',async()=>{
 vi.mocked(supabase.rpc).mockResolvedValueOnce({data:[row,{...row,client:'ivan',sent:425,goal:570,ceiling:540}],error:null} as never)
 const {rerender}=render(<Sourcing scope="risedtc"/>)
 expect(await screen.findByText('156 / 240')).toBeTruthy()
 expect(screen.queryByText('425 / 570')).toBeNull()
 rerender(<Sourcing scope="ivan"/>)
 expect(screen.queryByText('156 / 240')).toBeNull()
 expect(screen.getByText('425 / 570')).toBeTruthy()
})
it('separates converted arrivals, capacity, proposed spend and blocked activation',()=>{
 const forecast={basis:'Converted post arrivals + warm ready',active:7,weeks:8,low:171,high:202,uncertain:false}
 render(<SourcingRows rows={[{...row,forecast,shadow_room:0,peak:40,ordinary_review:['Unresolved charges']}]} now={now} failed={false}/>)
 expect(screen.getByText('Weekly range 171–202')).toBeTruthy()
 expect(screen.getByText(/24h including holds \$32.70/)).toBeTruthy()
 expect(screen.getByText(/Before activation · Unresolved charges/)).toBeTruthy()
 expect(screen.getByText(/\$40.00 exceptional day/)).toBeTruthy()
})
it('suppresses an uncertain forecast',()=>{
 const forecast={basis:'Historical sends by seat',active:2,weeks:8,uncertain:true}
 render(<SourcingRows rows={[{...row,forecast}]} now={now} failed={false}/>)
 expect(screen.queryByText(/Weekly range/)).toBeNull()
 expect(screen.getByText(/Too little history/)).toBeTruthy()
})
it('separates the historical provision from live holds and exposes remaining checks',()=>{
 render(<SourcingRows rows={[{...row,checks:{weekdays:2,weekend:true},exceptions:false,
   spend:{...row.spend,held:1.75,old:0,legacy_count:11,legacy_usd:5.60,outside:71.17}}]} now={now} failed={false}/>)
 expect(screen.getByText(/Historical estimate · \$5.60 across 11/)).toBeTruthy()
 expect(screen.getByText(/\$1.75 reserved · 0 old holds/)).toBeTruthy()
 expect(screen.getByText(/2\/3 weekdays · Weekend complete/)).toBeTruthy()
 expect(screen.getByText(/Exceptional spending off/)).toBeTruthy()
 expect(screen.getByText(/Included in 30 days · \$71.17/)).toBeTruthy()
})
it('shows matched receipts separately from retained supplier estimates and expires the check',()=>{
 const verification={checked:row.at,ok:true,closed:34940,historical_pending:21,historical_held:0.1084}
 const r={...row,warning:false,spend:{...row.spend,old:0},checks:{weekdays:0,weekend:false},verification}
 const {rerender}=render(<SourcingRows rows={[r]} now={now} failed={false}/>)
 expect(screen.getByText(/34940 Apify receipts matched/)).toBeTruthy()
 expect(screen.getByText(/Included in reserves · \$0.11 for 21/)).toBeTruthy()
 for (const v of [{...verification,ok:false},{...verification,checked:new Date(now-700000).toISOString()}]){
  rerender(<SourcingRows rows={[{...r,verification:v}]} now={now} failed={false}/>)
  expect(screen.getByText(/Variable costs unverified/)).toBeTruthy()
  expect(screen.getByText(/RISE · check/)).toBeTruthy()
  expect(screen.queryByText(/receipts matched/)).toBeNull()
 }
})

it('loads RISE author results only when opened and keeps unproductive authors searchable',async()=>{
 const base={profiles:100,failed:0,draws:1,qualified:4,ready:1,sent:2,accepted:1,booked:0,size_held:1,missing:1}
 vi.mocked(supabase.rpc).mockClear().mockResolvedValueOnce({data:{since:row.at,last:row.at,unattributed:1,rows:[
  {...base,slug:'test-founder'},{...base,slug:'empty-reads',profiles:0,ready:0,sent:0,qualified:0,accepted:0,missing:0,size_held:0}
 ]},error:null} as never)
 render(<SourcingRows rows={[row]} now={now} failed={false}/>)
 expect(supabase.rpc).not.toHaveBeenCalled()
 fireEvent.click(screen.getByText('Author yield and store checks'))
 expect(await screen.findByText('3.00%')).toBeTruthy()
 expect(supabase.rpc).toHaveBeenCalledWith('operator_rise_yield_v1')
 fireEvent.change(screen.getByRole('searchbox',{hidden:true}),{target:{value:'EMPTY'}})
 expect(screen.getByText('empty-reads')).toBeTruthy()
 expect(screen.queryByText('test-founder')).toBeNull()
})
it('keeps author detail off other accounts',()=>{
 render(<SourcingRows rows={[{...row,client:'ivan'}]} now={now} failed={false}/>)
 expect(screen.queryByText('Author yield and store checks')).toBeNull()
})
