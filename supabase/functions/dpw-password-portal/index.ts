import { createClient } from 'npm:@supabase/supabase-js@2';
import Stripe from 'npm:stripe@23.2.0';
import { applyChange, productRules, quote, requireReview as check, snapshot, verifiedMember } from '../_shared/portal.mjs';

// DPW_PASSWORD_PORTAL turns self-service on: 'live' (production) or 'sandbox' (Stripe test data).
// Any other value, or any missing/malformed setting, answers 404 to every request.
const env = (name: string) => Deno.env.get(name) ?? '';
const mode = env('DPW_PASSWORD_PORTAL');
const live = mode === 'live';
const PRODUCTION_ORIGIN = 'https://dearpastorswife.org';
const origin = env('DPW_PORTAL_ORIGIN');
const key = live ? env('DPW_PORTAL_LIVE_KEY') : env('DPW_PORTAL_TEST_KEY');
// The sandbox test clock comes only from this trusted server configuration, never from a request.
const clock = live ? null : env('DPW_TEST_CLOCK') || null;
const localTest = mode === 'sandbox' && env('DPW_LOCAL_TEST') === '1';
// DPW_PRODUCTS: products a partner's current gift may be on. DPW_AMOUNT_PRODUCTS ("25000:prod_…,…")
// and DPW_CUSTOM_PRODUCT: where a new amount goes (preset product for that amount, else custom).
let rules: ReturnType<typeof productRules> | null = null;
try { rules = productRules(env('DPW_AMOUNT_PRODUCTS'), env('DPW_CUSTOM_PRODUCT')); } catch { rules = null; }
const products = [...new Set([
  ...env('DPW_PRODUCTS').split(',').filter((id) => /^prod_[A-Za-z0-9]+$/.test(id)),
  ...(rules?.all ?? []),
])];
const originOk = live
  ? origin === PRODUCTION_ORIGIN
  : /^https:\/\/[a-z0-9.-]+$/.test(origin) ||
    (localTest && /^http:\/\/(?:127\.0\.0\.1|localhost):\d{2,5}$/.test(origin));
const enabled =
  (live ? /^rk_live_/.test(key) : mode === 'sandbox' && /^rk_test_/.test(key)) &&
  (clock === null || /^clock_[A-Za-z0-9]+$/.test(clock)) &&
  products.length > 0 &&
  rules !== null && rules.all.length > 0 &&
  originOk;

type Terms = ReturnType<typeof quote> & Record<string, unknown>;
type ChangeRecord = { id: string; state: 'preview' | 'applying' | 'review' | 'scheduled'; terms: Terms };
const noStore = { 'Cache-Control': 'no-store', Vary: 'Origin' };
const cors = {
  ...noStore,
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const db = enabled
  ? createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  : null;
const stripe = enabled
  ? new Stripe(key, { apiVersion: '2026-11-18.endive', timeout: 8000, maxNetworkRetries: 1 })
  : null;
function requireData<T>({ data, error }: { data: T | null; error: unknown }): NonNullable<T> {
  if (error || data == null) throw new Error('Unavailable');
  return data;
}
// Stripe's clock: real time in production, the sandbox test clock's frozen time in tests.
async function stripeNow(): Promise<number> {
  if (!clock) return Math.floor(Date.now() / 1000);
  const c = await stripe!.testHelpers.testClocks.retrieve(clock);
  check(c.status === 'ready' && !c.livemode);
  return c.frozen_time;
}

Deno.serve(async (req) => {
  if (!db || !stripe || req.headers.get('origin') !== origin) {
    return new Response(null, { status: 404, headers: noStore });
  }
  const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: cors });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  try {
    check(req.method === 'POST' && req.headers.get('content-type') === 'application/json');
    const token = req.headers.get('authorization')?.match(/^Bearer ([^ ]{1,8192})$/i)?.[1];
    if (!token) return reply({ error: 'Sign in to continue.' }, 401);
    const user = (await db.auth.getUser(token)).data.user;
    if (!user) return reply({ error: 'Sign in to continue.' }, 401);
    let email: string;
    try {
      email = verifiedMember(user);
    } catch {
      return reply({ error: 'Sign in to continue.' }, 401);
    }
    // Look up by both the Auth user and the email: any second record means a duplicate for staff.
    const fields = 'customer_id,subscription_id,user_id,email,verified';
    const byUser = requireData(await db.from('dpw_partners').select(fields).eq('user_id', user.id).limit(2));
    const byEmail = requireData(await db.from('dpw_partners').select(fields).eq('email', email).limit(2));
    const rows = [...new Map([...byUser, ...byEmail].map((r) => [r.customer_id, r])).values()];
    check(rows.length === 1 && rows[0].verified && rows[0].user_id === user.id && rows[0].email === email);
    // No account lookup: Stripe IDs are unique across accounts, so retrieving the staff-mapped
    // customer with this key already proves the key belongs to DPW's account.
    const now = await stripeNow();
    const fresh = () => snapshot(stripe, user, rows, { products, live, clock, now });
    let size = 0;
    const raw = await new Response(req.body?.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.length;
          if (size > 2048) throw new Error('Request too large');
          controller.enqueue(chunk);
        },
      }),
    )).text();
    const input = JSON.parse(raw);
    if (input.action === 'overview') {
      const prior = await db.from('dpw_changes').select('state,terms')
        .eq('user_id', user.id).in('state', ['applying', 'review', 'scheduled'])
        .filter('terms->>subscription', 'eq', rows[0].subscription_id)
        .order('expires_at', { ascending: false }).limit(1);
      const [latest] = requireData(prior);
      if (latest && Number(latest.terms.renewal) > now) {
        const t = latest.terms;
        if (latest.state === 'scheduled') {
          return reply({ current: t.current, renewal: t.renewal, pending: t.requested });
        }
        // An unfinished or uncertain change: staff check Stripe before anything else happens.
        return reply({ current: t.current, renewal: t.renewal, review: true });
      }
      const state = await fresh();
      return reply({ current: state.current, renewal: state.renewal });
    }
    if (input.action === 'quote') {
      const state = await fresh();
      // Without a custom-amount product only the preset amounts can be offered.
      const cents = /^\d{1,5}(?:\.\d{1,2})?$/.test(String(input.amount))
        ? Math.round(Number(input.amount) * 100) : NaN;
      if (!rules!.custom && Number.isSafeInteger(cents) && cents !== state.current && !rules!.presets.has(cents)) {
        return reply({ presets: [...rules!.presets.keys()].sort((a, b) => a - b) }, 422);
      }
      const terms = quote(state, input.amount, rules!);
      const record = requireData<{ id: string }>(
        await db.from('dpw_changes')
          .insert({ user_id: user.id, terms, expires_at: new Date(Date.now() + 300000).toISOString() })
          .select('id').single(),
      );
      return reply({ reference: record.id, current: terms.current, requested: terms.requested, renewal: terms.renewal });
    }
    check(
      input.action === 'confirm' && typeof input.reference === 'string' &&
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.reference),
    );
    const record = requireData<ChangeRecord>(
      await db.from('dpw_changes').select('id,state,terms')
        .eq('id', input.reference).eq('user_id', user.id).single(),
    );
    check(record.terms.subscription === rows[0].subscription_id);
    // A repeated confirmation (double-click, retry after a lost reply) reports the stored outcome.
    if (record.state === 'scheduled') return reply({ scheduled: true });
    if (record.state !== 'preview') return reply({ review: true }, 409);
    const current = await fresh();
    check(Object.entries(current).every(([field, value]) => record.terms[field] === value));
    // Claim the change atomically. The unique index allows one non-preview change per
    // subscription and renewal, so a second tab or second quote cannot also apply.
    requireData(
      await db.from('dpw_changes').update({ state: 'applying' })
        .eq('id', record.id).eq('user_id', user.id).eq('state', 'preview')
        .gt('expires_at', new Date().toISOString()).select('id').single(),
    );
    try {
      const applied_price = await applyChange(stripe, record.terms, await fresh(), record.id, now);
      requireData(
        await db.from('dpw_changes').update({ state: 'scheduled', applied_price })
          .eq('id', record.id).eq('user_id', user.id).eq('state', 'applying').select('id').single(),
      );
      return reply({ scheduled: true });
    } catch {
      // Outcome unknown: never retry or apply anything else. Staff reconcile with Stripe.
      await db.from('dpw_changes').update({ state: 'review' })
        .eq('id', record.id).eq('user_id', user.id).eq('state', 'applying');
      return reply({ review: true }, 409);
    }
  } catch {
    return reply({ error: 'We couldn’t confirm this request. Contact DPW privately.' }, 403);
  }
});
