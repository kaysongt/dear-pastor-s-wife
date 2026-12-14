// Offline rules for the partner portal: mapping, isolation, duplicates, staff separation,
// test-clock lookup and the one-change-per-renewal lock (in a real Postgres engine via PGlite).
// This is NOT the renewal proof: tests/portal-integration.mjs runs against Stripe's sandbox.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { applyChange, productRules, quote as rawQuote, snapshot, verifiedMember } from '../supabase/functions/_shared/portal.mjs';

const require = createRequire(process.env.NODE_PATH ? process.env.NODE_PATH + '/' : import.meta.url);
const NOW = 1_800_000_000;
const CLOCK = 'clock_A1';
const user = (over = {}) => ({
  id: 'u-a', email: 'Partner.A@example.org', email_confirmed_at: '2026-01-01',
  last_sign_in_at: new Date(Date.now() - 1000).toISOString(), app_metadata: {}, ...over,
});
const recordA = { customer_id: 'cus_A', subscription_id: 'sub_A', user_id: 'u-a', email: 'partner.a@example.org', verified: true };

function fakeStripe({ clock = CLOCK, extraCustomers = [] } = {}) {
  const customers = [
    { id: 'cus_A', email: 'partner.a@example.org', livemode: false, balance: 0, delinquent: false, test_clock: clock },
    { id: 'cus_B', email: 'partner.b@example.org', livemode: false, balance: 0, delinquent: false, test_clock: clock },
    ...extraCustomers,
  ];
  const price = (id, amount) => ({ id, product: 'prod_DPW', currency: 'usd', unit_amount: amount,
    recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } });
  const sub = (id, customer, amount) => ({
    id, customer, livemode: false, status: 'active', collection_method: 'charge_automatically',
    latest_invoice: { id: 'in_' + id, status: 'paid', amount_paid: amount }, schedule: null,
    items: { has_more: false, data: [{ id: 'si_' + id, quantity: 1, current_period_end: NOW + 86400 * 20, price: price('price_' + id, amount) }] },
  });
  const subs = { sub_A: sub('sub_A', 'cus_A', 10000), sub_B: sub('sub_B', 'cus_B', 5000) };
  const updates = new Map();
  const log = [];
  return {
    log, subs,
    customers: {
      retrieve: async (id) => structuredClone(customers.find((c) => c.id === id) ?? { id, deleted: true }),
      list: async ({ email, test_clock }) => {
        log.push(['customers.list', { email, test_clock }]);
        // Stripe's documented behaviour: test-clock customers are left out unless the clock is named.
        const data = customers.filter((c) => c.email === email && (c.test_clock ?? null) === (test_clock ?? null));
        return { has_more: false, data: structuredClone(data) };
      },
    },
    subscriptions: {
      list: async ({ customer }) => ({ has_more: false, data: structuredClone(Object.values(subs).filter((s) => s.customer === customer)) }),
      update: async (id, params, { idempotencyKey }) => {
        log.push(['subscriptions.update', idempotencyKey]);
        if (updates.has(idempotencyKey)) return structuredClone(updates.get(idempotencyKey));
        const s = subs[id];
        const it = s.items.data[0];
        assert.equal(params.items[0].id, it.id);
        assert.equal(params.proration_behavior, 'none');
        it.price = { ...params.items[0].price_data, id: 'price_new_' + updates.size, recurring: { ...params.items[0].price_data.recurring, usage_type: 'licensed' } };
        const out = { ...structuredClone(s), latest_invoice: s.latest_invoice.id };
        updates.set(idempotencyKey, out);
        return structuredClone(out);
      },
    },
  };
}
const opts = { products: ['prod_DPW', 'prod_P250'], live: false, clock: CLOCK, now: NOW };
const RULES = productRules('25000:prod_P250', 'prod_DPW');
const quote = (state, amount) => rawQuote(state, amount, RULES);
const reviews = (p) => assert.rejects(p, /Staff review required/);

test('test-clock customer is found only with the server-side clock filter', async () => {
  const stripe = fakeStripe();
  const s = await snapshot(stripe, user(), [recordA], opts);
  assert.equal(s.current, 10000);
  assert.deepEqual(stripe.log[0], ['customers.list', { email: 'partner.a@example.org', test_clock: CLOCK }]);
  await reviews(snapshot(fakeStripe(), user(), [recordA], { ...opts, clock: 'clock_OTHER' }));
  await reviews(snapshot(fakeStripe(), user(), [recordA], { ...opts, clock: null }));
});

test('live mode never accepts a clock or a test customer', async () => {
  await reviews(snapshot(fakeStripe(), user(), [recordA], { ...opts, live: true }));
  await reviews(snapshot(fakeStripe({ clock: null }), user(), [recordA], { ...opts, live: true, clock: null }));
});

test('one partner cannot read or change another partner', async () => {
  const stripe = fakeStripe();
  const b = user({ id: 'u-b', email: 'partner.b@example.org' });
  await reviews(snapshot(stripe, b, [recordA], opts)); // A's record presented with B's identity
  await reviews(snapshot(stripe, user(), [{ ...recordA, user_id: 'u-b' }], opts));
  await reviews(snapshot(stripe, user(), [{ ...recordA, customer_id: 'cus_B' }], opts));
  await reviews(snapshot(stripe, user(), [{ ...recordA, subscription_id: 'sub_B' }], opts));
  assert.equal(stripe.log.filter((l) => l[0] === 'subscriptions.update').length, 0);
});

test('duplicates and unverified mappings go to staff', async () => {
  await reviews(snapshot(fakeStripe(), user(), [recordA, { ...recordA, customer_id: 'cus_X' }], opts));
  await reviews(snapshot(fakeStripe(), user(), [], opts));
  await reviews(snapshot(fakeStripe(), user(), [{ ...recordA, verified: false }], opts));
  const dup = fakeStripe({ extraCustomers: [{ id: 'cus_A2', email: 'partner.a@example.org', livemode: false, test_clock: CLOCK }] });
  await reviews(snapshot(dup, user(), [recordA], opts));
});

test('stale sign-in, unconfirmed email and staff identities are refused', () => {
  assert.throws(() => verifiedMember(user({ last_sign_in_at: new Date(Date.now() - 601000).toISOString() })));
  assert.throws(() => verifiedMember(user({ email_confirmed_at: null })));
  assert.throws(() => verifiedMember(user({ app_metadata: { dpw_role: 'giving_admin' } })));
  assert.equal(verifiedMember(user()), 'partner.a@example.org');
});

test('a scheduled, cancelling or multi-item subscription goes to staff', async () => {
  for (const change of [
    (s) => { s.schedule = 'sub_sched_1'; },
    (s) => { s.cancel_at_period_end = true; },
    (s) => { s.latest_invoice.status = 'open'; },
    (s) => { s.items.data.push(structuredClone(s.items.data[0])); },
    (s) => { s.items.data[0].current_period_end = NOW + 60; },
  ]) {
    const stripe = fakeStripe();
    change(stripe.subs.sub_A);
    await reviews(snapshot(stripe, user(), [recordA], opts));
  }
});

test('automatic tax is accepted only while it adds nothing; the new amount goes on the right product', async () => {
  const stripe = fakeStripe();
  stripe.subs.sub_A.automatic_tax = { enabled: true, disabled_reason: null };
  const s = await snapshot(stripe, user(), [recordA], opts);
  assert.equal(s.automatic_tax, true);
  assert.equal(quote(s, '250').target_product, 'prod_P250', 'preset amount → preset product');
  assert.equal(quote(s, '300').target_product, 'prod_DPW', 'other amounts → custom product');
  assert.throws(() => rawQuote(s, '300', productRules('25000:prod_P250', '')), /Staff review/, 'no custom product → only presets');
  const taxed = fakeStripe();
  taxed.subs.sub_A.automatic_tax = { enabled: true, disabled_reason: null };
  taxed.subs.sub_A.latest_invoice.total_taxes = [{ amount: 700 }];
  await reviews(snapshot(taxed, user(), [recordA], opts));
  const broken = fakeStripe();
  broken.subs.sub_A.automatic_tax = { enabled: true, disabled_reason: 'requires_location_inputs' };
  await reviews(snapshot(broken, user(), [recordA], opts));
  const short = fakeStripe();
  short.subs.sub_A.latest_invoice.amount_paid = 9000;
  await reviews(snapshot(short, user(), [recordA], opts));
  assert.throws(() => productRules('250:prod_x,250:prod_y', ''));
  assert.throws(() => productRules('', 'price_123'));
});

test('$100 → $250 is one idempotent update with no new invoice', async () => {
  const stripe = fakeStripe();
  const terms = quote(await snapshot(stripe, user(), [recordA], opts), '250');
  assert.equal(terms.requested, 25000);
  const fresh = await snapshot(stripe, user(), [recordA], opts);
  const price = await applyChange(stripe, terms, fresh, 'ref-1', NOW);
  assert.match(price, /^price_new_/);
  // A retried confirmation with the same reference replays the same result.
  assert.equal(await applyChange(stripe, terms, fresh, 'ref-1', NOW), price);
  assert.equal(stripe.subs.sub_A.items.data.length, 1);
  assert.equal(stripe.subs.sub_A.items.data[0].price.unit_amount, 25000);
  assert.equal(stripe.subs.sub_A.items.data[0].price.product, 'prod_P250');
  assert.equal(stripe.subs.sub_A.latest_invoice.id, 'in_sub_A');
  // Terms quoted before the change no longer match the subscription.
  // Until the renewal is paid, a fresh read no longer matches (paid $100, price $250): staff only.
  await reviews(snapshot(stripe, user(), [recordA], opts));
  await reviews(applyChange(stripe, terms, { ...fresh, price: 'price_new_0', current: 25000 }, 'ref-2', NOW));
});

test('same-amount, out-of-range and past-renewal changes are refused', async () => {
  const stripe = fakeStripe();
  const s = await snapshot(stripe, user(), [recordA], opts);
  assert.throws(() => quote(s, '100'));
  assert.throws(() => quote(s, '0.50'));
  assert.throws(() => quote(s, '10000.01'));
  assert.throws(() => quote(s, '-5'));
  await reviews(applyChange(stripe, quote(s, '250'), s, 'ref', s.renewal - 100));
});

test('database: one applied change per renewal across tabs, clicks and retries', async () => {
  const { PGlite } = require('@electric-sql/pglite');
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role;`);
  await db.exec(readFileSync(new URL('../supabase/migrations/202612140001_dpw_partner_portal.sql', import.meta.url), 'utf8'));
  const terms = JSON.stringify({ subscription: 'sub_A', renewal: NOW + 86400, requested: 25000 });
  const insert = async () => (await db.query(
    `insert into dpw_changes(user_id,terms,expires_at) values ('00000000-0000-4000-8000-000000000001',$1,now()+interval '5 min') returning id`, [terms])).rows[0].id;
  const claim = (id) => db.query(`update dpw_changes set state='applying' where id=$1 and state='preview' and expires_at>now() returning id`, [id]);
  const tab1 = await insert(), tab2 = await insert();
  assert.equal((await claim(tab1)).rows.length, 1);
  assert.equal((await claim(tab1)).rows.length, 0, 'double-click: the second claim matches nothing');
  await assert.rejects(claim(tab2), /dpw_one_change|duplicate key/, 'second tab cannot claim the same renewal');
  await db.query(`update dpw_changes set state='review' where id=$1`, [tab1]);
  await assert.rejects(claim(await insert()), /duplicate key/, 'an uncertain change still blocks new ones');
  const expired = (await db.query(
    `insert into dpw_changes(user_id,terms,expires_at) values ('00000000-0000-4000-8000-000000000001',$1,now()-interval '1 s') returning id`,
    [JSON.stringify({ subscription: 'sub_Z', renewal: 1 })])).rows[0].id;
  assert.equal((await claim(expired)).rows.length, 0, 'expired previews cannot be confirmed');
  await assert.rejects(db.query(`insert into dpw_partners(customer_id,subscription_id,email,verified) values ('cus_1','sub_1','a@example.org',true)`), /check/);
  await assert.rejects(db.query(`insert into dpw_partners(customer_id,subscription_id,email) values ('cus_2','sub_2','Mixed@Example.org')`), /check/);
  const grants = await db.query(`select grantee, privilege_type from information_schema.role_table_grants where table_name in ('dpw_partners','dpw_changes') and grantee in ('anon','authenticated')`);
  assert.equal(grants.rows.length, 0, 'no browser role can read partner data');
});
