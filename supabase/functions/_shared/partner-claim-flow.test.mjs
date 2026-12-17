import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makePartnerClaimFlow } from './partner-claim-flow.mjs';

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
const claimId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const code = '592103';
function flowFixture() {
  const replaceable = fixture();
  const state = { queued:0, redeemed:false, writes:0, finalized:false };
  const { user, inboxProof: proof, nowMs } = replaceable;
  const deps = {
    ...replaceable, enabled:'synthetic-sandbox', clock:()=>nowMs,
    startChallenge:async()=>{state.queued++;},
    consumeChallenge:async(input)=>{
      if(input.claimId!==claimId || input.code!==code || state.redeemed) return null;
      state.redeemed=true;
      return {id:claimId,user,proof};
    },
    bindClaim:async({leaseId,record})=>{
      if(leaseId!==claimId || !state.redeemed || state.finalized || record.email!==user.email) return false;
      state.finalized=true; state.writes++;
      return true;
    },
  };
  return {deps,state};
}
test('disabled unless explicitly staged',async()=>{
  const {deps,state}=flowFixture();
  const flow=makePartnerClaimFlow({...deps,enabled:'live'});
  assert.deepEqual(await flow.request({email:'partner@example.test'}),{status:'disabled'});
  assert.deepEqual(await flow.complete({claimId,code}),{status:'disabled'});
  assert.equal(state.queued,0);
  assert.equal(state.writes,0);
});
test('cannot activate staging against live Stripe configuration',()=>{
  const {deps}=flowFixture();
  assert.throws(()=>makePartnerClaimFlow({...deps,config:{...deps.config,live:true}}),/sandbox/);
});
test('initial reply reveals nothing, even malformed or queue failure',async()=>{
  const {deps,state}=flowFixture();
  const flow=makePartnerClaimFlow(deps);
  const a=await flow.request({email:'someone@example.test'});
  assert.deepEqual(a,{status:'accepted'});
  assert.deepEqual(await flow.request({email:'bad'}),a);
  assert.deepEqual(await makePartnerClaimFlow({...deps,startChallenge:async()=>{throw Error('offline')}})
    .request({email:'partner@example.test'}),a);
  assert.equal(state.queued,1);
  assert.equal(state.writes,0);
});
test('verified request binds exactly once under replay and concurrency',async()=>{
  const {deps,state}=flowFixture();
  const flow=makePartnerClaimFlow(deps);
  const results=await Promise.all([flow.complete({claimId,code}),flow.complete({claimId,code})]);
  assert.deepEqual(results.map(x=>x.status).sort(),['bound','private-review']);
  assert.deepEqual(await flow.complete({claimId,code}),{status:'private-review'});
  assert.equal(state.writes,1);
});
test('authoritative data outage and rejected bind never claim success or leak ids',async()=>{
  const {deps,state}=flowFixture();
  const review={status:'private-review'};
  assert.deepEqual(await makePartnerClaimFlow(deps).complete({claimId,code:'100000'}),review);
  assert.deepEqual(await makePartnerClaimFlow({...deps,authoritativeCustomers:async()=>{throw Error('private')}})
    .complete({claimId,code}),review);
  assert.equal(state.writes,0);
  const x=flowFixture();
  assert.deepEqual(await makePartnerClaimFlow({...x.deps,bindClaim:async()=>false}).complete({claimId,code}),review);
  assert.equal(x.state.writes,0);
});
