import { createClient } from 'npm:@supabase/supabase-js@2';
import Stripe from 'npm:stripe@23.2.0';
import { quote, requireReview as check, scheduleChange, snapshot, verifiedMember } from '../_shared/portal.mjs';

const env = (name: string) => Deno.env.get(name) ?? '';
const origin = env('DPW_PORTAL_ORIGIN');
const key = env('DPW_PORTAL_TEST_KEY');
const testAccount = env('DPW_SANDBOX_ACCOUNT');
const products = env('DPW_PRODUCTS').split(',').filter((id) => /^prod_[A-Za-z0-9]+$/.test(id));
const enabled = env('DPW_PASSWORD_PORTAL') === 'sandbox' &&
  /^rk_test_/.test(key) && /^acct_[A-Za-z0-9]+$/.test(testAccount) &&
  products.length > 0 && /^https:\/\/[a-z0-9.-]+$/.test(origin);
type ChangeRecord = {
  id: string;
  state: 'preview' | 'applying' | 'review' | 'scheduled';
  terms: ReturnType<typeof quote> & Record<string, unknown>;
};
const noStore = { 'Cache-Control': 'no-store', Vary: 'Origin' };
const cors = {
  ...noStore,
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const db = enabled ? createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
}) : null;
const stripe = enabled ? new Stripe(key, {
  apiVersion: '2026-11-18.endive', timeout: 8000, maxNetworkRetries: 1,
}) : null;
function requireData<T>({data, error}: {data: T | null; error: unknown}): NonNullable<T> {
  if (error || data == null) throw new Error('Unavailable');
  return data;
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
    const email = verifiedMember(user);
    const rows = requireData(await db.from('dpw_partners')
      .select('customer_id,subscription_id,user_id,email,verified').eq('email', email).limit(2));
    check(rows.length === 1 && rows[0].verified && rows[0].user_id === user.id);
    check((await stripe.accounts.retrieve(null)).id === testAccount);
    const fresh = () => snapshot(stripe, user, rows, products, false);
    let size = 0;
    const raw = await new Response(req.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.length;
        if (size > 2048) throw new Error('Request too large');
        controller.enqueue(chunk);
      }
    }))).text();
    const input = JSON.parse(raw);
    if (input.action === 'overview') {
      const prior = await db.from('dpw_changes').select('state,terms')
        .eq('user_id',user.id).in('state',['applying','review','scheduled'])
        .filter('terms->>subscription','eq',rows[0].subscription_id)
        .order('expires_at',{ascending:false}).limit(1);
      const [latest] = requireData(prior);
      if (latest && Number(latest.terms.renewal) > Date.now() / 1000) {
        check(latest.state === 'scheduled');
        return reply({current:latest.terms.current, renewal:latest.terms.renewal, pending:latest.terms.requested});
      }
      const state = await fresh();
      return reply({ current: state.current, renewal: state.renewal });
    }
    if (input.action === 'quote') {
      const terms = quote(await fresh(), input.amount);
      const record = requireData<{id: string}>(await db.from('dpw_changes')
        .insert({ user_id:user.id, terms, expires_at:new Date(Date.now() + 300000).toISOString() })
        .select('id').single());
      return reply({ reference:record.id, current:terms.current, requested:terms.requested, renewal:terms.renewal });
    }
    check(input.action === 'confirm' && typeof input.reference === 'string' &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.reference));
    const record = requireData<ChangeRecord>(await db.from('dpw_changes').select('id,state,terms')
      .eq('id',input.reference).eq('user_id',user.id).single());
    check(record.terms.subscription === rows[0].subscription_id);
    if (record.state === 'scheduled') return reply({ scheduled:true });
    check(record.state === 'preview');
    const current = await fresh();
    check(Object.entries(current).every(([field,value]) => record.terms[field] === value));
    requireData(await db.from('dpw_changes').update({state:'applying'})
      .eq('id',record.id).eq('user_id',user.id).eq('state','preview')
      .gt('expires_at',new Date().toISOString()).select('id').single());
    try {
      const schedule_id = await scheduleChange(stripe,record.terms,await fresh(),record.id);
      requireData(await db.from('dpw_changes').update({state:'scheduled',schedule_id})
        .eq('id',record.id).eq('user_id',user.id).eq('state','applying').select('id').single());
      return reply({ scheduled:true });
    } catch {
      await db.from('dpw_changes').update({state:'review'})
        .eq('id',record.id).eq('user_id',user.id).eq('state','applying');
      throw new Error('Requires staff review');
    }
  } catch {
    return reply({ error:'We couldn’t confirm this request. Contact DPW privately.' }, 403);
  }
});
