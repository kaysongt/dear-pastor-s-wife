import { view } from './staff.mjs';
import { createClient } from 'npm:@supabase/supabase-js@2';
import Stripe from 'npm:stripe@23.2.0';
import {
  snapshot,
  quote,
  scheduleChange,
  verifiedMember,
  requireReview as check,
} from '../_shared/portal.mjs';
import { admin, preview, receipts, failureNotice } from '../_shared/outreach.mjs';
import { report } from '../_shared/ledger.mjs';
import { address, booking, subscribe } from '../_shared/intake.mjs';

const env = (k: string) => Deno.env.get(k) ?? '';
const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
async function digest(token: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('');
}
function valid<T>({ data, error }: { data: T | null; error: unknown }): NonNullable<T> {
  if (error || !data) throw Error();
  return data;
}
async function suppression(email: string) {
  const rows = valid(await db.from('dpw_suppressions').select('email').eq('email', email));
  return rows.length > 0;
}
// Only a separately verified private Systeme.io adapter may supply consent and tag readback.
async function bridge(action: string, payload: object) {
  const url = new URL(env('DPW_SYSTEME_BRIDGE'));
  check(url.protocol === 'https:' && env('DPW_BRIDGE_TOKEN') && env('DPW_SEGMENTS_VERIFIED') === 'yes');
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env('DPW_BRIDGE_TOKEN'), 'Content-Type': 'application/json' },
    redirect: 'error',
    body: JSON.stringify({ action, ...payload }),
  });
  check(response.ok);
  return response.json();
}
async function overview() {
  // Fail closed instead of returning a truncated report.
  const complete = async (table: string, columns: string) => {
    const query = db.from(table).select(columns, { count: 'exact' });
    const result = await (table === 'dpw_activity' ? query.eq('live', false) : query);
    check(!result.error && result.count === result.data?.length);
    return result.data! as unknown as Record<string, unknown>[];
  };
  const people = await complete(
    'dpw_partners',
    'customer_id,full_name,email,verified,frequency,commitment,tags',
  );
  const history = await complete(
    'dpw_activity',
    'customer_id,invoice,kind,cents,reference,occurred_at,missing',
  );
  return { people, history };
}
Deno.serve(async (req) => {
  if (env('DPW_PILOT') !== 'sandbox') return json({}, 404);
  try {
    const path = new URL(req.url).pathname.split('/').pop();
    if (path === 'staff' && req.method === 'GET') {
      const bearer = req.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
      check(bearer);
      admin((await db.auth.getUser(bearer)).data.user);
      return new Response(view, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'no-referrer',
        },
      });
    }
    check(req.method === 'POST');
    check(req.headers.get('content-type') === 'application/json');
    const raw = await req.text();
    check(raw.length < 16000);
    const input = JSON.parse(raw);
    if (path === 'booking') {
      check(env('DPW_BOOKING_QUEUE') === 'verified');
      return json(
        await booking(input, async (row: object) =>
          valid(await db.from('dpw_bookings').insert(row).select().single()),
        ),
      );
    }
    if (path === 'newsletter')
      return json(
        await subscribe(
          input,
          {
            unsubscribed: async (email: string) => (await bridge('suppression', { email })).blocked,
            optIn: async (data: object) => (await bridge('optIn', data)).id,
            read: (id: string) => bridge('read', { id }),
          },
          suppression,
          { ministry: env('DPW_HEART_TAG'), partner: env('DPW_VISION_TAG') },
        ),
      );
    const token = req.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1] ?? '';
    if (path === 'admin' || path === 'preview' || path === 'receipt') {
      const {
        data: { user },
      } = await db.auth.getUser(token);
      admin(user);
      const { people, history } = await overview();
      if (path === 'receipt') {
        const partners = people.filter((p) => p.customer_id === input.customer);
        check(partners.length === 1);
        const partner = partners[0];
        const owners = {
          stripe: env('DPW_STRIPE_EMAIL') !== 'confirmed-off',
          workflow: env('DPW_TRACKER_EMAIL') !== 'confirmed-off',
        };
        if (input.failure) {
          const failed = history.find((row) => row.reference === input.failure && row.kind === 'failed');
          check(failed && !history.some((row) => row.invoice === failed.invoice && row.kind === 'paid'));
          return json({ drafts: failureNotice(partner, failed, owners) });
        }
        return json({ drafts: receipts(partner, history, input.period, owners) });
      }
      if (path === 'preview')
        return json(
          await preview(
            user,
            people,
            { ...input, sender: env('DPW_APPROVED_SENDER') },
            async (email: string, tag: string) => {
              if (await suppression(email)) return null;
              return bridge('consent', { email, tag });
            },
          ),
        );
      return json({ people, history, summary: report(history, input.month, people) });
    }
    check(env('DPW_PORTAL') === 'sandbox' && env('DPW_OTP_SENDER_VERIFIED') === 'yes');
    const auth = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    }).auth;
    if (path === 'code') {
      const email = address(input.email);
      check(env('DPW_OTP_TTL_VERIFIED') === '300');
      await auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
      return json({ accepted: true });
    }
    let access = token;
    if (path === 'verify') {
      check(
        env('DPW_OTP_TTL_VERIFIED') === '300' &&
          typeof input.code === 'string' &&
          /^[0-9]{6,10}$/.test(input.code),
      );
      const result = await auth.verifyOtp({ type: 'email', email: address(input.email), token: input.code });
      access = result.data.session?.access_token ?? '';
      check(access);
    }
    const {
      data: { user },
    } = await db.auth.getUser(access);
    if (!user) throw Error();
    const email = verifiedMember(user);
    const hash = await digest(access);
    if (path !== 'verify')
      valid(
        await db
          .from('dpw_sessions')
          .select('user_id')
          .eq('user_id', user.id)
          .eq('token_hash', hash)
          .gt('expires_at', new Date().toISOString())
          .single(),
      );
    const records = valid(await db.from('dpw_partners').select('*').eq('email', email).limit(2));
    check(records.length === 1 && records[0].verified && records[0].user_id === user.id);
    const key = env('DPW_PORTAL_TEST_KEY');
    check(/^rk_test_/.test(key));
    const stripe = new Stripe(key, { apiVersion: '2026-11-18.endive' });
    check((await stripe.accounts.retrieve(null)).id === env('DPW_SANDBOX_ACCOUNT'));
    const fresh = () => snapshot(stripe, user, records, env('DPW_PRODUCTS').split(',').filter(Boolean));
    if (path === 'confirm') {
      const row = valid<{ id: string; state: string; terms: Record<string, unknown> }>(
        await db.from('dpw_changes').select('*').eq('id', input.reference).eq('user_id', user.id).single(),
      );
      if (row.state === 'scheduled') return json({ scheduled: true });
      check(row.state === 'preview');
      const current = await fresh();
      check(Object.entries(current).every(([k, v]) => row.terms[k] === v));
      valid(
        await db
          .from('dpw_changes')
          .update({ state: 'applying' })
          .eq('id', row.id)
          .eq('state', 'preview')
          .gt('expires_at', new Date().toISOString())
          .select()
          .single(),
      );
      try {
        const schedule_id = await scheduleChange(stripe, row.terms, await fresh(), row.id);
        valid(
          await db
            .from('dpw_changes')
            .update({ state: 'scheduled', schedule_id })
            .eq('id', row.id)
            .select()
            .single(),
        );
        return json({ scheduled: true });
      } catch {
        await db.from('dpw_changes').update({ state: 'review' }).eq('id', row.id).eq('state', 'applying');
        throw Error();
      }
    }
    const state = await fresh();
    const expires_at = new Date(Date.now() + 300000).toISOString();
    if (path === 'verify') {
      valid(
        await db
          .from('dpw_sessions')
          .insert({ token_hash: hash, user_id: user.id, expires_at })
          .select()
          .single(),
      );
      return json({ token: access, current: state.current, frequency: records[0].frequency });
    }
    if (path === 'preference') {
      check(['monthly', 'annual'].includes(input.frequency));
      valid(
        await db
          .from('dpw_partners')
          .update({ frequency: input.frequency })
          .eq('customer_id', state.customer)
          .eq('user_id', user.id)
          .select()
          .single(),
      );
      return json({ saved: true });
    }
    check(path === 'quote');
    const terms = quote(state, input.amount);
    const row = valid<{ id: string }>(
      await db.from('dpw_changes').insert({ user_id: user.id, terms, expires_at }).select('id').single(),
    );
    return json({
      reference: row.id,
      current: terms.current,
      requested: terms.requested,
      renewal: terms.renewal,
    });
  } catch {
    return json({ error: 'Request unavailable. Contact DPW privately.' }, 403);
  }
});
