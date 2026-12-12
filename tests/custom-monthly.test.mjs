import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseRequest,checkoutParams,trustedCheckout,paidInvoice,SOURCE} from '../supabase/functions/dpw-monthly/core.mjs';
const attempt='550e8400-e29b-41d4-a716-446655440000';
const input=(amount,rest={})=>({amount,attempt,confirmNew:true,...rest});
test('exact cents, boundaries, rejects coercion and extra fields',()=>{
 for (const [amount,cents] of [['75',7500],['63.01',6301],['1',100],['10000.00',1000000]]) {
   assert.deepEqual(parseRequest(input(amount)),{attempt,cents});
 }
 for (const amount of ['0.99','10000.01','-75',' 75','75e1','1.001','1,000.00','foo','',75,null]) assert.equal(parseRequest(input(amount)),null);
 assert.equal(parseRequest(input('75',{confirmNew:false})),null);
 assert.equal(parseRequest(input('75',{launch:'x'})),null);
 assert.equal(parseRequest(input('75',{attempt:'no'})),null);
});
test('uses USD monthly and preserves exact checkout amount; no fee markup',()=>{
 const p=checkoutParams(parseRequest(input('75.23')),'prod_test','dpw-custom-monthly-abcdefgh');
 assert.deepEqual(p.line_items,[{quantity:1,price_data:{product:'prod_test',currency:'usd',unit_amount:7523,recurring:{interval:'month'}}}]);
 assert.equal(p.mode,'subscription');
 assert.equal(p.automatic_tax.enabled,false);
 assert.equal(p.billing_address_collection,'required');
 assert.equal(p.phone_number_collection.enabled,true);
 assert.equal(p.subscription_data.metadata.source,SOURCE);
 assert.equal(p.success_url,'https://dearpastorswife.org/partnership.html?monthly_checkout=returned#give');
});
test('allows only Stripe-hosted checkout',()=>{
 assert.equal(trustedCheckout('https://checkout.stripe.com/c/pay/cs_test_example123'),true);
 assert.equal(trustedCheckout('https://checkout.stripe.com/g/pay/cs_test_example123#fixture'),true);
 assert.equal(trustedCheckout('https://checkout.stripe.com/g/pay/not-a-session'),false);
 for(const u of ['https://checkout.stripe.com.evil.test/c/pay/x','https://checkout.stripe.com@evil.test/c/pay/x','http://checkout.stripe.com/c/pay/x','https://checkout.stripe.com/elsewhere',null]) assert.equal(trustedCheckout(u),false);
});
test('isolates qualifying initial and renewal invoices and ignores unrelated/pending',()=>{
 const event={type:'invoice.paid',livemode:false,data:{object:{id:'in_123',status:'paid',livemode:false,currency:'usd',amount_paid:7523,billing_reason:'subscription_create',collection_method:'charge_automatically',status_transitions:{paid_at:1796922000},parent:{subscription_details:{subscription:'sub_123',metadata:{source:SOURCE}}}}}};
 assert.equal(paidInvoice(event,false)?.gift_kind,'initial');
 assert.equal(paidInvoice(event,false)?.amount_cents,7523);
 assert.equal(paidInvoice(event,true),null);
 const patch=extra=>({...event,data:{object:{...event.data.object,...extra}}});
 assert.equal(paidInvoice(patch({billing_reason:'subscription_cycle'}),false)?.gift_kind,'renewal');
 for(const e of [patch({amount_paid:0}),patch({status:'open'}),patch({parent:{}}),patch({billing_reason:'subscription_update'}),{...event,type:'checkout.session.completed'}]) assert.equal(paidInvoice(e,false),null);
});
