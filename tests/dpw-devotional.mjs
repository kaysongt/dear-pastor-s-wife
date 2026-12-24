import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {test} from 'node:test';
import {devotional} from '../supabase/functions/dpw-devotional/core.mjs';
const clock=1797440000, w='whsec_fake_fixture_only', ep='https://example.com/download', id='cs_test_paid1';
const session={id,status:'complete',mode:'payment',payment_status:'paid',livemode:false,payment_link:'plink_book',currency:'usd',amount_total:799,amount_subtotal:799,total_details:{amount_tax:0,amount_discount:0,amount_shipping:0},
 line_items:{has_more:false,data:[{quantity:1,amount_subtotal:799,price:{id:'price_book',product:'prod_book'}}]},
 payment_intent:{status:'succeeded',latest_charge:{paid:true,amount_refunded:0,disputed:false}},
 customer_details:{email:'buyer@example.com'}};
function setup() {
 let time=clock, existing=false, current=structuredClone(session), broken=false;
 const mails=[], calls=[];
 const handler=devotional({secret:'x'.repeat(32),webhookSecret:w,link:'plink_book',price:'price_book',product:'prod_book',expectedAccount:'acct_fixture',live:false,publicUrl:ep,
 retrieve:async x=>{calls.push(x);return current},claim:async()=>existing?{state:'sent'}:{state:'claimed',first_claimed_at:new Date(clock*1000).toISOString(),lease_id:'abc'},
 done:async()=>{existing=true},release:async()=>{},now:()=>time,
 send:async(...a)=>{if(broken)throw Error();mails.push(a)},readPdf:async()=>'%PDF-1.7'});
 function fire(event={}, s={}, {ts=clock,key=w}={}) {
  const body=JSON.stringify({type:'checkout.session.completed',livemode:false,...event,data:{object:{...session,...s}}});
  const sig=createHmac('sha256',key).update(`${ts}.${body}`).digest('hex');
  return handler(new Request(ep,{method:'POST',headers:{'Stripe-Signature':`t=${ts},v1=${sig}`},body}));
 }
 return {handler,fire,mails,calls,time:x=>time=x,broken:x=>broken=x,state:()=>current,edit:f=>f(current)};
}
test('paid card event delivers one private PDF and replay does not send again',async()=>{
 const f=setup();assert.equal((await f.fire({account:'acct_fixture'})).status,204);assert.equal((await f.fire()).status,204);assert.equal(f.mails.length,1);
 const [to,url,key]=f.mails[0];assert.equal(to,'buyer@example.com');assert.equal(key,'dpw-devotional-'+id);
 const response=await f.handler(new Request(url));assert.equal(response.status,200);assert.equal(await response.text(),'%PDF-1.7');assert.match(response.headers.get('cache-control'),/no-store/);
});
test('pending ACH sends nothing and paid async event delivers once',async()=>{
 const f=setup();assert.equal((await f.fire({},{payment_status:'unpaid'})).status,204);assert.deepEqual(f.calls,[]);
 assert.equal((await f.fire({type:'checkout.session.async_payment_succeeded'})).status,204);assert.equal(f.mails.length,1);
});
test('ignores other products, failed payments and mode and validates authoritative payment fields',async()=>{
 for(const [event,partial] of [[{type:'checkout.session.async_payment_failed'},{}],[{livemode:true},{}],[{account:'acct_wrong'},{}],[{},{payment_link:'plink_donation'}]]){
  const f=setup();assert.equal((await f.fire(event,partial)).status,204);assert.deepEqual(f.calls,[]);
 }
 for (const edit of [s=>s.amount_total=800,s=>s.currency='gbp',s=>s.line_items.data[0].price.id='price_donation',s=>s.payment_intent.latest_charge.amount_refunded=1,s=>s.payment_intent.latest_charge.disputed=true,s=>s.mode='subscription']){
  const f=setup();f.edit(edit);assert.equal((await f.fire()).status,(f.state().payment_intent.latest_charge.amount_refunded>0||f.state().payment_intent.latest_charge.disputed)?204:503);assert.equal(f.mails.length,0);
 }
});
test('rejects wrong signature and timestamps before reaching Stripe',async()=>{
 const f=setup();assert.equal((await f.fire({},{},{key:'wrong'})).status,400);assert.equal((await f.fire({},{},{ts:clock-301})).status,400);assert.deepEqual(f.calls,[]);
});
test('unsigned, changed, expired and post-refund links cannot download',async()=>{
 const f=setup();assert.equal((await f.handler(new Request(ep))).status,403);await f.fire();
 const url=f.mails[0][1];const changed=new URL(url);changed.searchParams.set('order','cs_test_other');
 assert.equal((await f.handler(new Request(changed))).status,403);
 f.edit(s=>s.payment_intent.latest_charge.amount_refunded=799);
 assert.equal((await f.handler(new Request(url))).status,403);
 f.time(clock+7*86400+1);assert.equal((await f.handler(new Request(url))).status,403);
});
test('delivery failure asks Stripe to retry instead of silently marking sent',async()=>{
 const f=setup();f.broken(true);assert.equal((await f.fire()).status,503);assert.equal(f.mails.length,0);
 f.broken(false);assert.equal((await f.fire()).status,204);assert.equal(f.mails.length,1);
});

test('paid exclusive or inclusive tax preserves exact 799 base; discounts cannot masquerade as tax',async()=>{
 for (const total of [799,865]) { const f=setup(); f.edit(s=>{s.amount_total=total;s.total_details.amount_tax=66}); assert.equal((await f.fire()).status,204);assert.equal(f.mails.length,1); }
 const f=setup();f.edit(s=>{s.amount_total=865;s.total_details.amount_tax=66;s.total_details.amount_discount=5});assert.equal((await f.fire()).status,503);assert.equal(f.mails.length,0);
});
