// End-to-end sandbox test for "Manage my partnership". Uses ONLY:
//   • the local Supabase stack (`supabase start`, Docker) with Mailpit catching every email,
//   • DPW's Stripe sandbox, with a new test clock and fictional @example.com partners,
//   • a real browser (Playwright) on http://127.0.0.1:8787.
// No live keys are accepted, nothing is emailed outside Mailpit, and no real donor is touched.
//
//   node tests/portal-integration.mjs setup     # Stripe clock + fictional partners, writes local env
//   supabase functions serve --env-file supabase/functions/.env.local   (separate terminal)
//   node tests/portal-integration.mjs run       # everything below, then advances the clock
//   node tests/portal-integration.mjs cleanup [clock_id]  # deletes the test clock and its fixtures
//
// Secrets come from the environment (CI secret store or the shell), never from source:
//   DPW_SETUP_KEY        sandbox key able to create test clocks, customers and subscriptions
//   DPW_PORTAL_TEST_KEY  the function's restricted sandbox key (rk_test_…)
//   DPW_SANDBOX_ACCOUNT  acct_… of DPW's Stripe sandbox (the setup key must belong to it; the
//                        portal key must read the fixtures the setup key creates there)
//   DPW_PRODUCTS         the sandbox monthly-giving product (prod_…)
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const require = createRequire(process.env.NODE_PATH ? process.env.NODE_PATH.replace(/[\\/]?$/, '/') : import.meta.url);
const Stripe = require('stripe');
const env = process.env;
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = new URL('../supabase/.temp/portal-fixture.json', import.meta.url);
const ENV_FILE = new URL('../supabase/functions/.env.local', import.meta.url);
const SITE = 'http://127.0.0.1:8787';
const MAILPIT = 'http://127.0.0.1:54324';
const DB_CONTAINER = 'supabase_db_dpw-monthly';
const results = [];
const pass = (name, detail = '') => { results.push(['PASS', name, detail]); console.log('PASS', name, detail); };
const secret = () => randomBytes(18).toString('base64url') + 'a1';

function stripeFor(key, label) {
  assert.match(key ?? '', /^(?:sk|rk)_test_/, `${label} must be a Stripe sandbox (test) key`);
  return new Stripe(key, { apiVersion: '2026-11-18.endive', maxNetworkRetries: 2 });
}
async function checkAccount(s, label) {
  assert.match(env.DPW_SANDBOX_ACCOUNT ?? '', /^acct_[A-Za-z0-9]+$/, 'DPW_SANDBOX_ACCOUNT must be an acct_ ID');
  const a = await s.accounts.retrieve(null);
  assert.equal(a.id, env.DPW_SANDBOX_ACCOUNT, `${label} belongs to a different Stripe account`);
}
// Runs one call with the portal key and reports whether Stripe allowed it.
async function allowed(call) {
  try { await call(); return true; } catch (e) {
    if (e?.type === 'StripePermissionError' || e?.statusCode === 403) return false;
    throw e;
  }
}

async function setup() {
  const s = stripeFor(env.DPW_SETUP_KEY, 'DPW_SETUP_KEY');
  assert.match(env.DPW_PORTAL_TEST_KEY ?? '', /^rk_test_/, 'DPW_PORTAL_TEST_KEY must be a restricted sandbox key (rk_test_)');
  const portal = stripeFor(env.DPW_PORTAL_TEST_KEY, 'DPW_PORTAL_TEST_KEY');
  await checkAccount(s, 'DPW_SETUP_KEY');
  const products = (env.DPW_PRODUCTS ?? '').split(',').filter(Boolean);
  assert(products.length && products.every((id) => /^prod_[A-Za-z0-9]+$/.test(id)), 'DPW_PRODUCTS must list prod_ IDs');
  for (const id of products) {
    const p = await s.products.retrieve(id);
    assert(!p.livemode && p.active, `${id} must be an active sandbox product`);
    const monthly = await s.prices.list({ product: id, active: true, type: 'recurring', limit: 100 });
    assert(monthly.data.some((x) => x.currency === 'usd' && x.recurring?.interval === 'month'), `${id} has no active monthly USD price`);
  }
  const product = products[0];
  // A throwaway product for partner D only: archiving it later makes Stripe refuse D's change
  // after the portal has claimed it, which is a genuinely uncertain outcome.
  const fixtureProduct = (await s.products.create({ name: 'DPW portal fixture (delete with clock)', metadata: { dpw_fixture: 'portal-sandbox' } })).id;
  // Like DPW's live presets, a $250 change must land on a "$250/month" product so receipts match.
  const product250 = (await s.products.create({ name: 'Monthly Partnership — $250/month (portal fixture)', metadata: { dpw_fixture: 'portal-sandbox' } })).id;
  let autoTax = false;
  const clock = await s.testHelpers.testClocks.create({
    frozen_time: Math.floor(Date.now() / 1000),
    name: 'DPW portal ' + new Date().toISOString().slice(0, 16),
  });
  console.log(`Portal fixture test clock: ${clock.id}`);
  const permissionClock = await s.testHelpers.testClocks.create({
    frozen_time: clock.frozen_time,
    name: 'DPW portal permission preflight ' + new Date().toISOString().slice(0, 16),
  });
  console.log(`Permission preflight test clock: ${permissionClock.id}`);
  const partners = {};
  // A/B/D share the portal's trusted clock; C is for direct key permission checks only.
  for (const [name, cents] of [['a', 10000], ['b', 5000], ['c', 4000], ['d', 6000]]) {
    const email = `dpw-portal-${name}-${randomBytes(4).toString('hex')}@example.com`;
    const customer = await s.customers.create({
      email, name: 'Fictional Partner ' + name.toUpperCase(), test_clock: (name === 'c' ? permissionClock : clock).id,
      address: { line1: '100 Example Street', city: 'Tulsa', state: 'OK', postal_code: '74103', country: 'US' },
      payment_method: 'pm_card_visa', invoice_settings: { default_payment_method: 'pm_card_visa' },
      metadata: { dpw_fixture: 'portal-sandbox' },
    });
    const params = {
      customer: customer.id,
      items: [{ quantity: 1, price_data: { product: name === 'd' ? fixtureProduct : product, currency: 'usd', unit_amount: cents, recurring: { interval: 'month' } } }],
      payment_behavior: 'error_if_incomplete',
      metadata: { source: 'dpw_custom_monthly_v1', dpw_fixture: 'portal-sandbox' },
    };
    let sub;
    if (name === 'a') {
      // 15 of DPW's 24 live monthly gifts have automatic tax on (at $0 tax): mirror that if this sandbox can.
      try { sub = await s.subscriptions.create({ ...params, automatic_tax: { enabled: true } }); autoTax = true; }
      catch (e) { console.log('Automatic tax not available in this sandbox:', e?.code ?? e?.type, '- partner A runs without it.'); }
    }
    sub ??= await s.subscriptions.create(params);
    assert.equal(sub.status, 'active');
    partners[name] = { email, customer: customer.id, subscription: sub.id, item: sub.items.data[0].id, cents, first_invoice: sub.latest_invoice };
  }
  // ---- Portal key: exactly the calls the function makes must work; anything broader must not. ----
  const C = partners.c;
  // A made-up charge ID can fail lookup before Stripe reaches the permission check.
  // Use a verified real *test-mode* charge on the disposable permission clock.
  const cPayments = (await s.paymentIntents.list({ customer: C.customer, limit: 10 })).data
    .filter((p) => p.status === 'succeeded');
  assert.equal(cPayments.length, 1, 'permission fixture must have exactly one successful sandbox payment');
  const cPayment = cPayments[0];
  assert(cPayment.livemode === false && cPayment.customer === C.customer && cPayment.amount_received === C.cents,
    'refund probe may target only the disposable fixture payment');
  const cCharge = cPayment.latest_charge;
  assert.match(typeof cCharge === 'string' ? cCharge : '', /^ch_[A-Za-z0-9]+$/, 'fixture must have a captured test charge');
  const needed = {
    'GET test clock (Test clocks: Read)': () => portal.testHelpers.testClocks.retrieve(permissionClock.id),
    'GET customer (Customers: Read)': () => portal.customers.retrieve(C.customer),
    'GET customers by email + test_clock (Customers: Read)': () => portal.customers.list({ email: C.email, test_clock: permissionClock.id, limit: 2 }),
    'GET subscriptions + latest_invoice (Subscriptions: Read, Invoices: Read)': () =>
      portal.subscriptions.list({ customer: C.customer, status: 'all', limit: 100, expand: ['data.latest_invoice'] }),
    'POST subscription item price, no proration (Subscriptions: Write)': () => portal.subscriptions.update(C.subscription, {
      items: [{ id: C.item, quantity: 1, price_data: { product, currency: 'usd', recurring: { interval: 'month', interval_count: 1 }, unit_amount: 4500 } }],
      proration_behavior: 'none', metadata: { dpw_portal_change: 'preflight' },
    }, { idempotencyKey: 'dpw-preflight-' + permissionClock.id }),
  };
  const refused = {
    'create a customer': () => portal.customers.create({ email: 'never@example.com' }),
    'create a payment': () => portal.paymentIntents.create({ amount: 100, currency: 'usd' }),
    'create a refund': () => portal.refunds.create({ charge: cCharge }),
    'advance a test clock': () => portal.testHelpers.testClocks.advance(permissionClock.id, { frozen_time: Math.floor(Date.now() / 1000) + 60 }),
    'list payment methods': () => portal.paymentMethods.list({ customer: C.customer }),
    'list charges': () => portal.charges.list({ limit: 1 }),
  };
  const report = [];
  for (const [name, call] of Object.entries(needed)) report.push([name, await allowed(call) ? 'allowed' : 'MISSING']);
  for (const [name, call] of Object.entries(refused)) {
    let ok;
    // Stripe checks permissions before validating, so any non-permission error means the key got through.
    try { ok = await allowed(call); } catch { ok = true; }
    report.push(['must not ' + name, ok ? 'TOO BROAD' : 'refused']);
  }
  for (const [name, state] of report) console.log(`portal key: ${state.padEnd(9)} ${name}`);
  assert(report.every(([, state]) => state === 'allowed' || state === 'refused'), 'DPW_PORTAL_TEST_KEY permissions need changing (see lines above)');
  const cAfter = await s.subscriptions.retrieve(C.subscription);
  assert.equal(cAfter.items.data[0].price.unit_amount, 4500);
  assert.equal(cAfter.latest_invoice, C.first_invoice, 'the write created no invoice');
  delete partners.c;
  await s.testHelpers.testClocks.del(permissionClock.id);

  await mkdir(new URL('../supabase/.temp/', import.meta.url), { recursive: true });
  await writeFile(FIXTURE, JSON.stringify({ clock: clock.id, product, fixtureProduct, product250, autoTax, partners }, null, 2));
  // The clock ID reaches the function only through this trusted server-side configuration.
  await writeFile(ENV_FILE, [
    'DPW_PASSWORD_PORTAL=sandbox', 'DPW_LOCAL_TEST=1', `DPW_PORTAL_ORIGIN=${SITE}`,
    `DPW_PORTAL_TEST_KEY=${env.DPW_PORTAL_TEST_KEY}`, `DPW_PRODUCTS=${[...products, fixtureProduct].join(',')}`, `DPW_TEST_CLOCK=${clock.id}`,
    `DPW_AMOUNT_PRODUCTS=25000:${product250},9000:${fixtureProduct}`, `DPW_CUSTOM_PRODUCT=${product}`,
  ].join('\n') + '\n');
  console.log(`Sandbox ready: clock ${clock.id}, fictional partners A $100 and B $50. Start the function, then run.`);
}

function supabaseStatus() {
  const out = execFileSync(env.SUPABASE_BIN || 'supabase', ['status', '-o', 'env'], { encoding: 'utf8', shell: process.platform === 'win32' });
  const vars = Object.fromEntries(out.split(/\r?\n/).map((l) => l.match(/^([A-Z_]+)="?(.*?)"?$/)).filter(Boolean).map((m) => [m[1], m[2]]));
  assert.match(vars.API_URL, /^http:\/\/127\.0\.0\.1:54321$/, 'local Supabase must be running');
  assert.match(vars.PUBLISHABLE_KEY ?? '', /^sb_publishable_/, 'Supabase CLI too old: no publishable key');
  return vars;
}
function sql(statement) {
  return execFileSync('docker', ['exec', DB_CONTAINER, 'psql', '-U', 'postgres', '-tAc', statement], { encoding: 'utf8' }).trim();
}

// The real pages, with the test-only backend and page security policy for this machine.
function staticServer(api, publishable) {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, SITE).pathname.replace(/^\/$/, '/index.html');
    if (path.includes('..')) { res.writeHead(400).end(); return; }
    try {
      let body = await readFile(ROOT + path.slice(1));
      if (path === '/partner-sign-in.html') {
        body = body.toString('utf8')
          .replace('data-auth-origin=""', `data-auth-origin="${api}"`)
          .replace('data-public-key=""', `data-public-key="${publishable}"`)
          .replace('connect-src https://*.supabase.co', `connect-src ${api}`);
      }
      res.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  return new Promise((ok) => server.listen(8787, '127.0.0.1', () => ok(server)));
}

async function mailTo(address, subject, since) {
  for (let i = 0; i < 60; i++) {
    const found = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent('to:' + address)}`)).json();
    const m = (found.messages ?? []).find((x) => subject.test(x.Subject) && Date.parse(x.Created) >= since - 2000);
    if (m) return (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json();
    await sleep(500);
  }
  throw new Error(`No "${subject}" email for ${address} in Mailpit`);
}
const mailCount = async (address) =>
  ((await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent('to:' + address)}`)).json()).messages ?? []).length;
function linkIn(message) {
  const href = message.HTML.match(/href="([^"]*partner-sign-in\.html\?token_hash=[^"]+)"/)?.[1]?.replace(/&amp;/g, '&');
  assert(href?.startsWith(SITE + '/partner-sign-in.html?token_hash='), 'email link points at the sign-in page');
  return href;
}

async function run() {
  const fx = JSON.parse(await readFile(FIXTURE, 'utf8'));
  const sb = supabaseStatus();
  const API = sb.API_URL, PUB = sb.PUBLISHABLE_KEY, SERVICE = sb.SERVICE_ROLE_KEY;
  const s = stripeFor(env.DPW_SETUP_KEY, 'DPW_SETUP_KEY');
  await checkAccount(s, 'DPW_SETUP_KEY');
  const FN = `${API}/functions/v1/dpw-password-portal`;
  const admin = (path, init = {}) => fetch(API + path, { ...init, headers: { apikey: SERVICE, Authorization: 'Bearer ' + SERVICE, 'Content-Type': 'application/json', ...init.headers } });
  const token = async (email, password) => {
    const r = await fetch(`${API}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: PUB, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
    return r.ok ? (await r.json()).access_token : null;
  };
  const fn = async (bearer, body) => {
    const r = await fetch(FN, { method: 'POST', headers: { apikey: PUB, Origin: SITE, 'Content-Type': 'application/json', ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const server = await staticServer(API, PUB);
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ channel: env.PW_CHANNEL || undefined });
  try {
    // ---- Provision: staff invite verified partners; staff identity is separate ----------------
    const A = fx.partners.a, B = fx.partners.b, D = fx.partners.d;
    const invited = {};
    for (const p of [A, B, D]) {
      const since = Date.now();
      const r = await admin('/auth/v1/invite', { method: 'POST', body: JSON.stringify({ email: p.email }) });
      assert.equal(r.status, 200, 'staff invite');
      const user = await r.json();
      invited[p.email] = { user, since };
      const row = await admin('/rest/v1/dpw_partners', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({
        customer_id: p.customer, subscription_id: p.subscription, user_id: user.id, email: p.email,
        full_name: 'Fictional', verified: true, verified_by: 'sandbox-fixture', verified_at: new Date().toISOString() }) });
      assert.equal(row.status, 201, 'partner mapping stored');
      p.user = user.id;
    }
    const staffEmail = `dpw-staff-${randomBytes(3).toString('hex')}@example.com`, staffPassword = secret();
    assert.equal((await admin('/auth/v1/admin/users', { method: 'POST', body: JSON.stringify({ email: staffEmail, password: staffPassword, email_confirm: true, app_metadata: { dpw_role: 'giving_admin' } }) })).status, 200);
    const signup = await fetch(`${API}/auth/v1/signup`, { method: 'POST', headers: { apikey: PUB, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `dpw-stranger-${randomBytes(3).toString('hex')}@example.com`, password: secret() }) });
    assert.notEqual(signup.status, 200, 'public signup is disabled');
    pass('provisioning', 'staff invites only; public signup refused');

    // ---- Password setup from the invite email (Mailpit) -----------------------------------------
    async function choosePassword(page, link, password) {
      await page.goto(link);
      assert.equal(new URL(page.url()).search, '', 'token taken out of the address bar');
      await page.fill('#dpw-partner-new-password', password);
      await page.fill('#dpw-partner-new-password-again', password);
      await page.click('#dpw-partner-set-password button');
      await page.waitForFunction(() => /password is set|couldn’t set your password/.test(document.getElementById('dpw-partner-status').textContent));
      return page.textContent('#dpw-partner-status');
    }
    const ctxA = await browser.newContext(), ctxB = await browser.newContext(), ctxD = await browser.newContext();
    for (const [p, ctx] of [[A, ctxA], [B, ctxB], [D, ctxD]]) {
      const link = linkIn(await mailTo(p.email, /partner account/, invited[p.email].since));
      p.password = secret();
      const page = await ctx.newPage();
      assert.match(await choosePassword(page, link, p.password), /password is set/);
      assert.match(await choosePassword(page, link, secret()), /couldn’t set your password/, 'invite link works once');
      await page.close();
    }
    pass('password setup', 'invite link from Mailpit sets a password once; reuse refused');

    // ---- Sign in and see only your own gift -------------------------------------------------
    async function signIn(page, email, password) {
      const trace = [];
      const watchResponse = (response) => {
        const path = new URL(response.url()).pathname;
        if (path === '/auth/v1/token' || path === '/functions/v1/dpw-password-portal') {
          trace.push(`${path} ${response.request().method()} ${response.status()}`);
        }
      };
      const watchFailure = (request) => {
        const path = new URL(request.url()).pathname;
        if (path === '/auth/v1/token' || path === '/functions/v1/dpw-password-portal') {
          const reason = request.failure()?.errorText;
          trace.push(`${path} ${request.method()} ${/^net::ERR_[A-Z_]+$/.test(reason ?? '') ? reason : 'request failed'}`);
        }
      };
      page.on('response', watchResponse);
      page.on('requestfailed', watchFailure);
      try {
        await page.goto(SITE + '/partner-sign-in.html');
        await page.fill('#dpw-partner-email', email);
        await page.fill('#dpw-partner-password', password);
        await page.click('#dpw-partner-login button');
        await page.waitForFunction(() => !document.getElementById('dpw-partner-summary').hidden || /Couldn’t open/.test(document.getElementById('dpw-partner-status').textContent));
        const summary = await page.textContent('#dpw-partner-summary');
        assert(summary, `sign-in did not return a gift overview: ${trace.join('; ') || 'no auth or portal response'}`);
        return summary;
      } finally {
        page.off('response', watchResponse);
        page.off('requestfailed', watchFailure);
      }
    }
    const tab1 = await ctxA.newPage(), tabB = await ctxB.newPage();
    const subA0 = await s.subscriptions.retrieve(A.subscription);
    const renewal = subA0.items.data[0].current_period_end;
    const summaryA = await signIn(tab1, A.email, A.password);
    assert.match(summaryA, /Current monthly gift: \$100\.00\. Next renewal: /);
    const summaryB = await signIn(tabB, B.email, B.password);
    assert.match(summaryB, /\$50\.00/); assert.doesNotMatch(summaryB, /\$100/);
    pass('sign-in', 'A sees $100 + renewal; B sees only $50');

    // ---- Second tab, double-click and lost confirmation ---------------------------------------
    async function quoteIn(page, amount) {
      const got = page.waitForResponse((r) => r.url() === FN && r.request().postDataJSON()?.action === 'quote');
      await page.fill('#dpw-partner-amount', amount);
      await page.click('#dpw-partner-change button');
      const body = await (await got).json();
      await page.waitForSelector('#dpw-partner-confirm:not([hidden])');
      return body.reference;
    }
    const R1 = await quoteIn(tab1, '250');
    assert.match(await tab1.textContent('#dpw-partner-status'), /\$100\.00 to \$250\.00.*No charge today/);
    const tab2 = await ctxA.newPage();
    await signIn(tab2, A.email, A.password);
    const R2 = await quoteIn(tab2, '300');
    let confirmsSent = 0, serverReply = null;
    await tab1.route(FN, async (route) => {
      if (route.request().postDataJSON()?.action !== 'confirm') return route.continue();
      confirmsSent++;
      const response = await route.fetch();          // the server receives and applies it...
      serverReply = { status: response.status(), body: await response.json() };
      await route.abort('connectionreset');          // ...but the browser never hears back
    });
    await tab1.evaluate(() => { const b = document.getElementById('dpw-partner-confirm'); b.click(); b.click(); });
    await tab1.waitForFunction(() => /couldn’t confirm whether/.test(document.getElementById('dpw-partner-status').textContent));
    assert.equal(confirmsSent, 1, 'double-click sent one confirmation');
    assert.deepEqual(serverReply, { status: 200, body: { scheduled: true } });
    assert(await tab1.isHidden('#dpw-partner-confirm') && await tab1.isHidden('#dpw-partner-change'), 'no retry offered after a lost reply');
    const tab2Reply = tab2.waitForResponse((r) => r.url() === FN && r.request().postDataJSON()?.action === 'confirm');
    await tab2.click('#dpw-partner-confirm');
    assert.notEqual((await tab2Reply).status(), 200, 'second tab cannot apply another change');
    await tab2.waitForFunction(() => /couldn’t confirm whether/.test(document.getElementById('dpw-partner-status').textContent));
    const tokenA = await token(A.email, A.password);
    assert.deepEqual((await fn(tokenA, { action: 'confirm', reference: R1 })).body, { scheduled: true }, 'replay reports the stored result');
    const subA1 = await s.subscriptions.retrieve(A.subscription);
    assert.equal(subA1.metadata.dpw_portal_change, R1);
    assert.notEqual(subA1.metadata.dpw_portal_change, R2);
    assert.equal(subA1.items.data.length, 1);
    assert.equal(subA1.items.data[0].id, subA0.items.data[0].id, 'same subscription item');
    assert.equal(subA1.items.data[0].price.unit_amount, 25000);
    assert.equal(subA1.items.data[0].price.product, fx.product250, 'new amount on the $250 product');
    assert.equal(Boolean(subA1.automatic_tax?.enabled), fx.autoTax, 'tax setting unchanged');
    assert.equal(subA1.items.data[0].current_period_end, renewal, 'billing date unchanged');
    assert.equal(subA1.latest_invoice, A.first_invoice, 'no new invoice today');
    const invoicesNow = await s.invoices.list({ customer: A.customer, limit: 10 });
    assert.equal(invoicesNow.data.length, 1, 'still only the first $100 invoice');
    assert.equal((await s.invoiceItems.list({ customer: A.customer, pending: true })).data.length, 0, 'no pending proration items');
    assert.equal((await s.subscriptions.list({ customer: A.customer, status: 'all' })).data.length, 1, 'no second subscription');
    const changesA = sql(`select state, count(*) from public.dpw_changes where terms->>'subscription'='${A.subscription}' and state<>'preview' group by state`);
    assert.equal(changesA, 'scheduled|1', 'exactly one applied change recorded');
    assert.match(await signIn(tab1, A.email, A.password), /will be \$250\.00/);
    assert(await tab1.isHidden('#dpw-partner-change'));
    pass('one change', `double-click, second tab and lost reply → one $250 update; before ${A.subscription}/${subA0.items.data[0].id} $100, after ${subA1.id}/${subA1.items.data[0].id} $250; invoices still 1 (${A.first_invoice}); 0 pending items`);

    // ---- Account isolation -----------------------------------------------------------------
    const tokenB = await token(B.email, B.password);
    const stolen = await fn(tokenB, { action: 'confirm', reference: R1 });
    assert.equal(stolen.status, 403, "B cannot confirm A's change");
    const ownB = await fn(tokenB, { action: 'overview' });
    assert.equal(ownB.body.current, 5000);
    const direct = await fetch(`${API}/rest/v1/dpw_partners?select=*`, { headers: { apikey: PUB, Authorization: 'Bearer ' + tokenB } });
    assert(direct.status >= 400 || (await direct.json()).length === 0, 'partners table not readable by a signed-in partner');
    const directChanges = await fetch(`${API}/rest/v1/dpw_changes?select=*`, { headers: { apikey: PUB, Authorization: 'Bearer ' + tokenB } });
    assert(directChanges.status >= 400 || (await directChanges.json()).length === 0, 'changes table not readable');
    assert.equal((await s.subscriptions.retrieve(B.subscription)).items.data[0].price.unit_amount, 5000);
    pass('isolation', "B can't see or confirm A's change; tables closed to browsers");

    // ---- Uncertain result → staff review, never a second change ----------------------------------
    const q = await fn(tokenB, { action: 'quote', amount: '75' });
    assert.equal(q.status, 200);
    sql(`update public.dpw_changes set state='applying' where id='${q.body.reference}'`); // as if the server died mid-call
    assert.equal((await fn(tokenB, { action: 'overview' })).body.review, true, 'partner told it is with staff');
    assert.equal((await fn(tokenB, { action: 'confirm', reference: q.body.reference })).status, 409);
    const q2 = await fn(tokenB, { action: 'quote', amount: '80' });
    assert.notEqual((await fn(tokenB, { action: 'confirm', reference: q2.body.reference })).status, 200, 'no new change while one is uncertain');
    const subB = await s.subscriptions.retrieve(B.subscription);
    assert.equal(subB.items.data[0].price.unit_amount, 5000); assert(!subB.metadata.dpw_portal_change);
    assert.match(await signIn(tabB, B.email, B.password), /with the DPW team for review/);
    // Genuine: Stripe refuses D's change after the portal has claimed it (product archived meanwhile).
    const tokenD = await token(D.email, D.password);
    const qD = await fn(tokenD, { action: 'quote', amount: '90' });
    assert.equal(qD.status, 200);
    await s.products.update(fx.fixtureProduct, { active: false });
    const cD = await fn(tokenD, { action: 'confirm', reference: qD.body.reference });
    assert.deepEqual(cD, { status: 409, body: { review: true } }, 'failed Stripe write after the claim goes to review');
    assert.equal(sql(`select state from public.dpw_changes where id='${qD.body.reference}'`), 'review');
    assert.deepEqual(await fn(tokenD, { action: 'confirm', reference: qD.body.reference }), { status: 409, body: { review: true } }, 'retry blocked');
    await s.products.update(fx.fixtureProduct, { active: true });
    const qD2 = await fn(tokenD, { action: 'quote', amount: '95' });
    assert.notEqual((await fn(tokenD, { action: 'confirm', reference: qD2.body.reference })).status, 200, 'no new change while one is in review');
    assert.equal((await fn(tokenD, { action: 'overview' })).body.review, true);
    const subD = await s.subscriptions.retrieve(D.subscription);
    assert.equal(subD.items.data[0].price.unit_amount, 6000); assert(!subD.metadata.dpw_portal_change);
    await s.products.update(fx.fixtureProduct, { active: false });
    pass('uncertain → review', 'simulated crash (B) and a real Stripe refusal after the claim (D) both land in review, block retries and new changes; Stripe unchanged');

    // ---- Sessions and staff separation -----------------------------------------------------------
    assert.equal((await fn(null, { action: 'overview' })).status, 401, 'no token');
    assert.equal((await fn('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.forged', { action: 'overview' })).status, 401, 'forged token');
    const tokenOut = await token(A.email, A.password);
    await fetch(`${API}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: PUB, Authorization: 'Bearer ' + tokenOut } });
    assert.notEqual((await fn(tokenOut, { action: 'overview' })).status, 200, 'signed-out token refused');
    const tokenOld = await token(A.email, A.password);
    sql(`update auth.users set last_sign_in_at = now() - interval '11 minutes' where id='${A.user}'`);
    assert.equal((await fn(tokenOld, { action: 'overview' })).status, 401, 'sign-in older than 10 minutes refused');
    const staffToken = await token(staffEmail, staffPassword);
    assert(staffToken, 'staff account exists');
    assert.equal((await fn(staffToken, { action: 'overview' })).status, 401, 'staff identity is not a partner');
    pass('sessions + staff', 'no/forged/signed-out/stale tokens and staff accounts refused');

    // ---- Password reset --------------------------------------------------------------------------
    const nobody = `dpw-nobody-${randomBytes(3).toString('hex')}@example.com`;
    const reset = await ctxA.newPage();
    await reset.goto(SITE + '/partner-sign-in.html');
    await reset.click('#dpw-partner-forgot-toggle');
    await reset.fill('#dpw-partner-forgot-email', nobody);
    await reset.click('#dpw-partner-forgot button');
    await reset.waitForFunction(() => /If that email belongs/.test(document.getElementById('dpw-partner-status').textContent));
    const keepToken = await token(A.email, A.password);
    const since = Date.now();
    await reset.click('#dpw-partner-forgot-toggle');
    await reset.fill('#dpw-partner-forgot-email', A.email);
    await reset.click('#dpw-partner-forgot button');
    await reset.waitForFunction(() => /If that email belongs/.test(document.getElementById('dpw-partner-status').textContent));
    const resetLink = linkIn(await mailTo(A.email, /Reset/, since));
    const oldPassword = A.password;
    A.password = secret();
    assert.match(await choosePassword(reset, resetLink, A.password), /password is set/);
    assert.equal(await token(A.email, oldPassword), null, 'old password no longer works');
    assert(await token(A.email, A.password), 'new password works');
    assert.notEqual((await fn(keepToken, { action: 'overview' })).status, 200, 'sessions from before the reset are ended');
    assert.equal(await mailCount(nobody), 0, 'unknown address gets no email (same on-screen answer)');
    pass('password reset', 'Mailpit link resets once; old password and old sessions stop working');

    // ---- Renewal on the test clock --------------------------------------------------------------
    for (const target of [renewal + 2 * 3600, renewal + 2 * 86400]) {
      await s.testHelpers.testClocks.advance(fx.clock, { frozen_time: target });
      for (let i = 0; i < 120; i++) {
        if ((await s.testHelpers.testClocks.retrieve(fx.clock)).status === 'ready') break;
        await sleep(2000);
      }
      const inv = await s.invoices.list({ subscription: A.subscription, limit: 10 });
      if (inv.data.some((i) => i.billing_reason === 'subscription_cycle' && i.status === 'paid')) break;
    }
    const invA = (await s.invoices.list({ subscription: A.subscription, limit: 10 })).data;
    const cycleA = invA.filter((i) => i.billing_reason === 'subscription_cycle');
    assert.equal(invA.length, 2, 'two invoices: the first gift and one renewal');
    assert.equal(cycleA.length, 1);
    assert.equal(cycleA[0].status, 'paid');
    assert.equal(cycleA[0].amount_paid, 25000, 'renewal paid at $250');
    assert.equal(cycleA[0].lines.data.length, 1, 'one line, no proration');
    const piA = (await s.paymentIntents.list({ customer: A.customer, limit: 10 })).data.filter((p) => p.status === 'succeeded');
    assert.deepEqual(piA.map((p) => p.amount).sort((a, b) => a - b), [10000, 25000], 'exactly two payments: $100 then $250');
    const subA2 = await s.subscriptions.retrieve(A.subscription);
    assert.equal(subA2.status, 'active'); assert.equal(subA2.items.data.length, 1);
    assert.equal(subA2.items.data[0].id, subA0.items.data[0].id, 'same item after renewal');
    assert.equal((await s.subscriptions.list({ customer: A.customer, status: 'all' })).data.length, 1);
    const cycleB = (await s.invoices.list({ subscription: B.subscription, limit: 10 })).data.filter((i) => i.billing_reason === 'subscription_cycle');
    assert.equal(cycleB.length, 1); assert.equal(cycleB[0].amount_paid, 5000, "B's renewal unchanged at $50");
    const after = await signIn(tab1, A.email, A.password);
    assert.match(after, /Current monthly gift: \$250\.00/); assert.doesNotMatch(after, /will be/);
    assert.equal(cycleA[0].total, 25000, 'no tax added at renewal');
    pass('renewal', `test clock → one paid $250 renewal ${cycleA[0].id}${fx.autoTax ? ' (automatic tax on, $0 tax)' : ''} on ${subA2.id}/${subA2.items.data[0].id} (unchanged IDs); payments $100 + $250 only; B ${B.subscription} renewed at $50 (${cycleB[0].id})`);
  } finally {
    await browser.close();
    server.close();
  }
  if (env.GITHUB_STEP_SUMMARY) {
    const { appendFile } = await import('node:fs/promises');
    await appendFile(env.GITHUB_STEP_SUMMARY, ['## Partner portal sandbox run', '', '| Result | Check | Evidence (sandbox IDs, fictional partners) |', '|---|---|---|',
      ...results.map(([r, n, d]) => `| ${r} | ${n} | ${d.replace(/\|/g, '/')} |`), '', `Test clock: ${fx.clock}`, ''].join('\n'));
  }
  console.log(`\n${results.length} checks passed. Clock ${fx.clock} kept for review; delete it with: node tests/portal-integration.mjs cleanup`);
}

async function cleanup() {
  // Deleting the test clock deletes its fictional customers, subscriptions and invoices.
  const id = process.argv[3] ?? JSON.parse(await readFile(FIXTURE, 'utf8')).clock;
  assert.match(id ?? '', /^clock_[A-Za-z0-9]+$/, 'usage: cleanup <clock_id>');
  const s = stripeFor(env.DPW_SETUP_KEY, 'DPW_SETUP_KEY');
  await checkAccount(s, 'DPW_SETUP_KEY');
  const clock = await s.testHelpers.testClocks.retrieve(id);
  assert(!clock.livemode && clock.name?.startsWith('DPW portal '), 'only DPW portal test clocks are deleted');
  await s.testHelpers.testClocks.del(id);
  console.log('Deleted test clock', id, 'and its fictional customers.');
}

const command = process.argv[2];
const job = { setup, run, cleanup }[command];
if (!job) { console.error('Usage: node tests/portal-integration.mjs setup|run|cleanup'); process.exit(2); }
// Logs are public: print only a scrubbed message, never request/response objects or headers.
function scrub(text) {
  return String(text)
    .replace(/\b(?:sk|rk|pk)_(?:test|live)_[A-Za-z0-9]+/g, '[stripe-key]')
    .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+/g, '[supabase-key]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[jwt]')
    .replace(/(token_hash=|access_token=|refresh_token=|Bearer\s+)[^&\s"']+/gi, '$1[redacted]')
    .replace(/(password\W{1,3})[^\s,"'}]+/gi, '$1[redacted]');
}
job().catch((error) => {
  console.error('FAIL', scrub(error?.message ?? error));
  if (error?.requestId) console.error('Stripe request', error.requestId, error.type, error.code ?? '');
  const where = String(error?.stack ?? '').split('\n').find((l) => l.includes('portal-integration.mjs'));
  if (where) console.error(scrub(where.trim()));
  process.exitCode = 1;
});
