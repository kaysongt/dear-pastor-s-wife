const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const stripe = require('stripe')('sk_test_local_fixture_only');
const { snapshot, quote, scheduleChange } = require('../supabase/functions/_shared/portal.mjs');
const { booking, subscribe } = require('../supabase/functions/_shared/intake.mjs');
const { signedEvent, reconcile, exportPayment, report } = require('../supabase/functions/_shared/ledger.mjs');
const { activity } = require('../supabase/functions/_shared/activity.mjs');
const { admin, preview, receipts, failureNotice } = require('../supabase/functions/_shared/outreach.mjs');
const writer = require('../supabase/private/register.js');
const email = 'partner@example.com',
  member = { id: 'user', email, email_confirmed_at: true, last_sign_in_at: new Date().toISOString() };
const person = {
  email,
  user_id: 'user',
  customer_id: 'cus_1',
  subscription_id: 'sub_1',
  verified: true,
  frequency: 'monthly',
  tags: ['test'],
};
const customer = { email, id: 'cus_1', livemode: false };
const page = (...data) => ({ data, has_more: false });
const sub = {
  id: 'sub_1',
  customer: customer.id,
  livemode: false,
  status: 'active',
  collection_method: 'charge_automatically',
  latest_invoice: { id: 'in_a', amount_paid: 10000, status: 'paid' },
  items: page({
    id: 'si_1',
    quantity: 1,
    current_period_end: Math.floor(Date.now() / 1000) + 86400,
    price: {
      id: 'price_a',
      product: 'prod_1',
      unit_amount: 10000,
      currency: 'usd',
      recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
    },
  }),
};
test('identity, duplicates, arrears, scheduled, expired and stale fail closed', async () => {
  const get = (c = [customer], s = [sub], u = member, p = [person]) =>
    snapshot({ customers: { list: () => page(...c) }, subscriptions: { list: () => page(...s) } }, u, p, [
      'prod_1',
    ]);
  const fresh = await get();
  for (const args of [
    [[customer, customer]],
    [[{ ...customer, id: 'cus_2' }]],
    [undefined, [sub, sub]],
    [undefined, [{ ...sub, schedule: 'sched' }]],
    [undefined, [{ ...sub, status: 'past_due' }]],
    [undefined, [{ ...sub, id: 'sub_other' }]],
    [undefined, undefined, { ...member, last_sign_in_at: '2000-01-01' }],
    [undefined, undefined, member, [person, person]],
  ])
    await assert.rejects(get(...args), /review/);
  const q = quote(fresh, '250');
  assert.equal(q.requested, 25000);
  await assert.rejects(scheduleChange({}, q, { ...fresh, invoice: 'in_b' }, 'retry'), /review/);
});
test('local PostgreSQL private queue stores six fields, blocks anonymous access, guards concurrent renewal and retries', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon;create role authenticated;create role service_role;');
    for (const name of fs.readdirSync('supabase/migrations'))
      await db.exec(fs.readFileSync('supabase/migrations/' + name, 'utf8'));
    const data = {
      email,
      name: 'QA Test',
      organization: 'Synthetic',
      event: 'Test day',
      date: '2027-01-12',
      message: 'Line 1\nLine 2',
    };
    const save = async (row) =>
      (
        await db.query(
          'insert into dpw_bookings(email,name,organization,event,date,message) values($1,$2,$3,$4,$5,$6) returning id,email,name,organization,event,date::text,message',
          Object.values(row),
        )
      ).rows[0];
    assert.equal((await booking(data, save)).accepted, true);
    for (const delta of [{ email: 'nope' }, { message: '' }, { date: '2027-02-30' }])
      await assert.rejects(booking({ ...data, ...delta }, save));
    await assert.rejects(booking(data, async () => ({ ...data, id: 'x', message: 'lost' })));
    assert.deepEqual(
      (await db.query('select email,name,organization,event,date::text,message from dpw_bookings')).rows,
      [data],
    );
    const donor = crypto.randomUUID(),
      req = crypto.randomUUID();
    const claimCheckout = async (id) =>
      (await db.query('select dpw_claim_checkout($1,$2,7500) as allowed', [donor, id])).rows[0].allowed;
    assert.equal(await claimCheckout(req), true);
    assert.equal(await claimCheckout(req), true);
    assert.equal(await claimCheckout(crypto.randomUUID()), false);
    await db.exec('set role anon');
    await assert.rejects(db.query('select * from dpw_bookings'), /permission denied/);
    await db.exec('reset role');
    const terms = JSON.stringify({ subscription: 'sub_1', renewal: 123 });
    await db.query(
      "insert into dpw_changes(user_id,terms,expires_at) select gen_random_uuid(),$1,now()+interval '1 min' from generate_series(1,2)",
      [terms],
    );
    const ids = (await db.query('select id from dpw_changes')).rows;
    const claim = (id) =>
      db.query(
        "update dpw_changes set state='applying' where id=$1 and state='preview' and expires_at>now() returning id",
        [id],
      );
    const result = await Promise.allSettled([claim(ids[0].id), claim(ids[1].id)]);
    assert.equal(result.filter((x) => x.status === 'fulfilled').length, 1);
    assert.match(result.find((x) => x.status === 'rejected').reason.message, /dpw_one_change/);
    assert.equal((await claim(ids[0].id)).rows.length, 0);
  } finally {
    await db.close();
  }
});
test('two distinct simulated Systeme signups, refusal, tag readback and suppression on both paths', async () => {
  const contacts = [],
    segments = { partner: 'vision-test', ministry: 'heart-test' };
  const api = {
    optIn: ({ tag, email }) => contacts.push({ tags: [tag], email, subscribed: true }),
    read: (id) => contacts[id - 1],
    unsubscribed: () => false,
  };
  const join = (track, extra = {}, blocked = false) =>
    subscribe(
      { track, firstName: 'Test', email: track + '@example.com' },
      { ...api, ...extra },
      () => blocked,
      segments,
    );
  await join('partner');
  await join('ministry');
  assert.deepEqual(
    contacts.map((c) => c.tags),
    [['vision-test'], ['heart-test']],
  );
  await assert.rejects(join('partner', {}, true));
  await assert.rejects(join('ministry', { unsubscribed: () => true }));
  await assert.rejects(join('partner', { optIn: () => null }));
  await assert.rejects(join('partner', { optIn: () => 2 }));
  assert.equal(contacts.length, 2);
  assert.throws(() => admin({ ...member, user_metadata: { dpw_role: 'giving_admin' } }));
  const staff = { ...member, app_metadata: { dpw_role: 'giving_admin' } };
  for (const [systemeBlocked, workspaceBlocked, explicit, count] of [
    [false, false, true, 1],
    [true, false, true, 0],
    [false, true, true, 0],
    [false, false, false, 0],
  ]) {
    const draft = await preview(
      staff,
      [person, person],
      { sender: 'test@dearpastorswife.org', tag: 'test', subject: 'Test', text: 'Test only' },
      () => ({ explicit, systemeBlocked, workspaceBlocked }),
    );
    assert.equal(draft.recipientCount, count);
  }
});
const source = { source: 'dpw_custom_monthly_v1' };
const invoice = {
  id: 'in_a',
  livemode: false,
  currency: 'usd',
  amount_paid: 7523,
  customer: 'cus_1',
  collection_method: 'charge_automatically',
  status: 'paid',
  billing_reason: 'subscription_cycle',
  status_transitions: { paid_at: 1797034318 },
  parent: { subscription_details: { subscription: 'sub_1', metadata: source } },
  lines: page({ pricing: { price_details: { product: 'prod_1' } } }),
};
const payment = {
  id: 'inpay_a',
  amount_paid: 7523,
  currency: 'usd',
  status: 'paid',
  invoice: 'in_a',
  livemode: false,
  payment: { type: 'payment_intent', payment_intent: 'pi_a' },
};
const charge = {
  id: 'ch_a',
  currency: 'usd',
  customer: 'cus_1',
  status: 'succeeded',
  amount_captured: 7523,
  paid: true,
  captured: true,
  payment_intent: 'pi_a',
  livemode: false,
};
const api = {
  invoices: { retrieve: () => invoice },
  checkout: {
    sessions: {
      list: () =>
        page({
          status: 'complete',
          metadata: source,
          subscription: 'sub_1',
          customer: 'cus_1',
          livemode: false,
          mode: 'subscription',
        }),
    },
  },
  invoicePayments: { list: () => page(payment) },
  paymentIntents: {
    retrieve: () => ({ ...charge, id: 'pi_a', latest_charge: charge, amount_received: 7523 }),
  },
};
test('signed renewal, tampering, wrong invoice, uncaptured, replay with lost acknowledgement and separate reporting', async () => {
  const payload = JSON.stringify({ type: 'invoice.paid', livemode: false, data: { object: invoice } }),
    secret = 'whsec_synthetic_only';
  const sig = stripe.webhooks.generateTestHeaderString({ payload, secret });
  const event = await signedEvent(stripe, payload, sig, secret);
  await assert.rejects(signedEvent(stripe, payload + ' ', sig, secret));
  const read = () => reconcile(api, event, { live: false, product: 'prod_1' });
  const row = await read();
  assert.ok(row.missing.includes('email'));
  payment.invoice = 'in_other';
  await assert.rejects(read());
  payment.invoice = 'in_a';
  charge.captured = false;
  await assert.rejects(read());
  charge.captured = true;
  const rows = [
    [
      'Gift date & time (CT)',
      'Full name',
      'Receipt email',
      'Phone number',
      'Street address',
      'City',
      'State / Province',
      'ZIP / Postal code',
      'Country',
      'Gift amount',
      'Currency',
      'Frequency',
      'Payment method',
      'Payment reference',
      'Payment status',
    ],
  ];
  const sink = writer({
    live: false,
    canonical: (x) => x,
    tab: { getName: () => 'All donations', getDataRange: () => ({ getValues: () => rows }) },
    lock: { waitLock() {}, releaseLock() {} },
    writeRaw(_, values) {
      rows.push(values);
      throw Error('lost');
    },
  });
  await assert.rejects(exportPayment(row, sink), /lost/);
  assert.equal(await exportPayment(await read(), sink), 'existing');
  assert.equal(rows.length, 2);
  assert.equal(rows[1][9], 75.23);
  assert.equal(rows[1][13], 'pi_a');
  await assert.rejects(exportPayment(row, { ...sink, live: true }));
  const refund = await activity(
    {
      type: 'refund.created',
      livemode: false,
      data: {
        object: {
          id: 're_a',
          status: 'succeeded',
          payment_intent: 'pi_a',
          charge: 'ch_a',
          currency: 'usd',
          livemode: false,
          amount: 500,
          created: 1797034319,
        },
      },
    },
    false,
    'prod_1',
    () => row,
  );
  const failed = { ...row, kind: 'failed', invoice: 'in_b' };
  assert.deepEqual(
    report([row, refund, failed, { ...row, kind: 'pending' }], '2026-12', [{ commitment: 10000 }]),
    { paid: 7523, refund: 500, pending: 0, failed: 7523, commitment: 10000, unknownCommitments: 0 },
  );
  const owners = { stripe: false, workflow: false };
  assert.equal(receipts(person, [row], '2026-12', {}).length, 0);
  assert.equal(receipts(person, [row], '2026-12', owners).length, 1);
  assert.equal(receipts({ ...person, frequency: 'annual' }, [row], '2026', owners).length, 1);
  assert.equal(failureNotice(person, failed, owners).length, 1);
  assert.equal(failureNotice(person, row, owners).length, 0);
});

test('private devotional response refuses another user, wrong product, refund or missing capture', async () => {
  const { devotional } = require('../supabase/functions/_shared/delivery.mjs');
  const sale = {
    id: 'cs_test_1',
    mode: 'payment',
    livemode: false,
    status: 'complete',
    currency: 'usd',
    payment_status: 'paid',
    amount_total: 799,
    line_items: page({ price: { product: 'prod_book' }, quantity: 1 }),
    payment_intent: {
      id: 'pi_book',
      status: 'succeeded',
      currency: 'usd',
      livemode: false,
      amount_received: 799,
      latest_charge: {
        payment_intent: 'pi_book',
        captured: true,
        paid: true,
        amount_refunded: 0,
        amount_captured: 799,
        livemode: false,
      },
    },
  };
  let reads = 0;
  const input = {
    account: 'acct_test',
    product: 'prod_book',
    user: member,
    order: { userId: member.id, session: sale.id },
    live: false,
    stripe: {
      accounts: { retrieve: () => ({ id: 'acct_test' }) },
      checkout: { sessions: { retrieve: () => sale } },
    },
    readPrivate: () => {
      reads++;
      return new TextEncoder().encode('%PDF-synthetic');
    },
  };
  await assert.rejects(devotional({ ...input, user: { ...member, id: 'other' } }));
  await assert.rejects(devotional({ ...input, product: 'prod_other' }));
  const charge = sale.payment_intent.latest_charge;
  charge.captured = false;
  await assert.rejects(devotional(input));
  charge.captured = true;
  charge.amount_refunded = 799;
  await assert.rejects(devotional(input));
  charge.amount_refunded = 0;
  assert.equal(reads, 0);
  const response = await devotional(input);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(reads, 1);
});
