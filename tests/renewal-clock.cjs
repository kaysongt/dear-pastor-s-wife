// Explicit opt-in. Uses only new synthetic test-clock customers on an approved Stripe sandbox.
const assert = require('node:assert/strict');
const { quote, snapshot, scheduleChange } = require('../supabase/functions/_shared/portal.mjs');
const { checkoutParams } = require('../supabase/functions/dpw-monthly/core.mjs');

const { setTimeout: pause } = require('node:timers/promises');
const env = process.env;
async function run() {
  assert.equal(env.DPW_CLOCK_RUN, 'synthetic-only');
  assert.match(env.DPW_CLOCK_KEY, /^rk_test_/);
  const s = require('stripe')(env.DPW_CLOCK_KEY);
  const account = (await s.accounts.retrieve(null)).id;
  assert.equal(account, env.DPW_SANDBOX_ACCOUNT);
  const product = env.DPW_MONTHLY_PRODUCT;
  assert.equal((await s.products.retrieve(product)).livemode, false);
  const now = Math.floor(Date.now() / 1000);
  const clock = await s.testHelpers.testClocks.create({ frozen_time: now, name: 'Synthetic DPW renewals' });
  const cases = [];
  // Separate clock fixture for the Checkout line item. The hosted signup must also be tested.
  for (const cents of [7523, 10000]) {
    const email = 'dpw-' + crypto.randomUUID() + '@example.com';
    const customer = await s.customers.create({
      email,
      test_clock: clock.id,
      payment_method: 'pm_card_visa',
      invoice_settings: { default_payment_method: 'pm_card_visa' },
    });
    const params = checkoutParams({ cents }, product, 'dpw-custom-monthly-abcdefgh');
    const sub = await s.subscriptions.create({
      customer: customer.id,
      items: params.line_items,
      metadata: params.subscription_data.metadata,
      payment_behavior: 'error_if_incomplete',
    });
    assert.equal(sub.items.data.length, 1);
    assert.equal(sub.status, 'active');
    const renewal = sub.items.data[0].current_period_end;
    if (cents === 10000) {
      const user = { id: 'test', email, email_confirmed_at: true, last_sign_in_at: new Date().toISOString() };
      const record = {
        verified: true,
        user_id: user.id,
        email,
        customer_id: customer.id,
        subscription_id: sub.id,
      };
      const state = await snapshot(s, user, [record], [product]);
      await scheduleChange(s, quote(state, '250'), state, crypto.randomUUID());
    }
    const current = await s.subscriptions.retrieve(sub.id);
    assert.equal(current.latest_invoice, sub.latest_invoice);
    assert.equal(current.items.data.length, 1);
    assert.equal(current.items.data[0].price.unit_amount, cents);
    const charges = await s.charges.list({ customer: customer.id });
    assert.deepEqual(
      charges.data.map((c) => c.amount_captured),
      [cents],
    );
    cases.push({ sub, customer, renewal, target: cents === 10000 ? 25000 : cents });
  }
  const boundary = Math.max(...cases.map((c) => c.renewal));
  for (const frozen_time of [boundary + 60, boundary + 7200]) {
    await s.testHelpers.testClocks.advance(clock.id, { frozen_time });
    let ready = false;
    for (let i = 0; i < 60; i++) {
      await pause(2000);
      if ((await s.testHelpers.testClocks.retrieve(clock.id)).status === 'ready') {
        ready = true;
        break;
      }
    }
    assert.ok(ready, 'Clock timeout');
  }
  for (const { sub, customer, target } of cases) {
    const list = await s.subscriptions.list({ customer: customer.id, status: 'all' });
    assert.deepEqual(
      list.data.map((x) => x.id),
      [sub.id],
    );
    assert.deepEqual(
      list.data[0].items.data.map((i) => i.price.unit_amount),
      [target],
    );
    const invoices = (await s.invoices.list({ subscription: sub.id })).data;
    assert.equal(invoices.length, 2);
    const renewals = invoices.filter((i) => i.billing_reason === 'subscription_cycle');
    assert.deepEqual(
      renewals.map((i) => i.amount_paid),
      [target],
    );
    assert.equal(renewals[0].lines.data.length, 1);
    assert.equal(renewals[0].lines.data[0].parent.subscription_item_details.proration, false);
    assert.deepEqual(
      (await s.charges.list({ customer: customer.id })).data.map((c) => c.amount_captured),
      [target, sub.items.data[0].price.unit_amount],
    );
    console.log({ subscription: sub.id, invoice: renewals[0].id, cents: target });
  }
}
run().catch((e) => {
  console.error(e.type || e.name, e.requestId || e.code);
  process.exitCode = 1;
});
