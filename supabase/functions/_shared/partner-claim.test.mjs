import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findClaimEligibility } from './partner-claim.mjs';

function fixture() {
  const nowMs = Date.now();
  const config = { account:'acct_sandbox', live:false, clock:null, products:['prod_monthly'], now:Math.floor(nowMs/1000) };
  const user = { id:'fake-user',email:'partner@example.test',email_confirmed_at:new Date(nowMs-1000).toISOString(),last_sign_in_at:new Date(nowMs-1000).toISOString(),app_metadata:{} };
  const customer = { id:'cus_example',email:user.email,livemode:false };
  const s = { id:'sub_example',customer:customer.id,livemode:false,status:'active',latest_invoice:{ status:'paid',amount_paid:10000,id:'in_paid' },collection_method:'charge_automatically',items:{has_more:false,data:[{ id:'si_item',quantity:1,current_period_end:config.now+86400,price:{id:'price_1',product:'prod_monthly',currency:'usd',unit_amount:10000,recurring:{interval:'month',interval_count:1,usage_type:'licensed'}} }]} };
  const roster = { complete:true,account:config.account,live:false,clock:null,checkedAtMs:nowMs,matches:[customer] };
  const all = { has_more:false,data:[s] };
  const stripe = {
    accounts:{retrieve:async()=>({id:config.account})},
    customers:{retrieve:async()=>customer,list:async()=>({has_more:false,data:[customer]})},
    subscriptions:{list:async()=>all},
  };
  return { config, nowMs, user, stripe, roster, all, s,
    authoritativeCustomers:async()=>roster, existingBindings:async()=>[],
    inboxProof:{ purpose:'dpw-first-claim',email:user.email,userId:user.id,consumed:true,verifiedAtMs:nowMs } };
}
test('one confirmed monthly gift is eligible to bind; no writes',async()=>{
  const out=await findClaimEligibility(fixture());
  assert.deepEqual(out,{customer_id:'cus_example',subscription_id:'sub_example',user_id:'fake-user',email:'partner@example.test',verified:true});
  assert.ok(Object.isFrozen(out));
});
for (const [label,mutate] of [
  ['unverified claim', f=>{f.inboxProof.consumed=false;}],
  ['claim for another person', f=>{f.inboxProof.userId='someone-else';}],
  ['expired claim', f=>{f.inboxProof.verifiedAtMs-=300000;}],
  ['staff identity', f=>{f.user.app_metadata.dpw_role='staff';}],
  ['partial roster', f=>{f.roster.complete=false;}],
  ['stale roster', f=>{f.roster.checkedAtMs-=60000;}],
  ['other Stripe account', f=>{f.stripe.accounts.retrieve=async()=>({id:'acct_other'});}],
  ['ambiguous email, including case variants', f=>{f.roster.matches.push({id:'cus_other',email:'Partner@example.test'});}],
  ['offline gift with no Stripe customer', f=>{f.roster.matches=[];}],
  ['devotional purchase with no subscription', f=>{f.all.data=[];}],
  ['uncertain subscription pagination', f=>{f.all.has_more=true;}],
  ['duplicate subscriptions', f=>{f.all.data.push({...f.s,id:'sub_other'});}],
  ['existing binding', f=>{f.existingBindings=async()=>[{verified:false}];}],
  ['wrong product', f=>{f.s.items.data[0].price.product='prod_other';}],
  ['unpaid invoice', f=>{f.s.latest_invoice.status='open';}],
]) test(label+' goes to private review', async()=>{
  const f=fixture();mutate(f);
  await assert.rejects(findClaimEligibility(f),/Staff review required/);
});
