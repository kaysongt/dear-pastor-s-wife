import Stripe from 'npm:stripe@23.2.0';
import {createClient} from 'npm:@supabase/supabase-js@2';
import {ORIGIN, parseRequest, checkoutParams, trustedCheckout, paidInvoice} from './core.mjs';

const live = Deno.env.get('DPW_MONTHLY_MODE') === 'live';
const key = Deno.env.get('DPW_MONTHLY_STRIPE_KEY') ?? '';
const secret = Deno.env.get('DPW_MONTHLY_WEBHOOK_SECRET') ?? '';
const product = Deno.env.get('DPW_MONTHLY_PRODUCT') ?? '';
const identifier = Deno.env.get('DPW_MONTHLY_INTEGRATION_ID') ?? '';
const salt = Deno.env.get('DPW_MONTHLY_RATE_SALT') ?? '';
const ready = new RegExp('^rk_' + (live ? 'live' : 'test') + '_').test(key) &&
  /^whsec_/.test(secret) && /^prod_[A-Za-z0-9]+$/.test(product) &&
  /^dpw-custom-monthly-[a-z]{8}$/.test(identifier) && salt.length >= 32;
const stripe = ready ? new Stripe(key, {apiVersion:'2026-11-18.endive', timeout: 8000, maxNetworkRetries: 1}) : null;
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const cors = {'Access-Control-Allow-Origin':ORIGIN,'Access-Control-Allow-Methods':'POST, OPTIONS',
              'Access-Control-Allow-Headers':'Content-Type','Vary':'Origin','Cache-Control':'no-store'};
function reply(status:number, data:object, headers:Record<string,string> = {}) {
  return Response.json(data, {status, headers:{...cors,...headers}});
}
async function body(req: Request, max: number) {
  const reader=req.body?.getReader();
  if (!reader) throw new Error('empty');
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let read=0, str='';
  for (;;) {
    const {done,value}=await reader.read();
    if (done) break;
    read+=value.byteLength;
    if (read>max) { await reader.cancel(); throw new Error('body too large'); }
    str+=decoder.decode(value,{stream:true});
  }
  return str+decoder.decode();
}
async function ipDigest(ip:string) {
  const enc=new TextEncoder();
  const hmac=await crypto.subtle.importKey('raw',enc.encode(salt),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const hash=await crypto.subtle.sign('HMAC',hmac,enc.encode(ip));
  return [...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
Deno.serve(async req => {
  const path = new URL(req.url).pathname.replace(/\/$/,'').split('/').at(-1);
  if (path !== 'webhook' && path !== 'checkout') return reply(404,{error:'Not found'});
  if (path === 'checkout' && req.headers.get('origin') !== ORIGIN) return reply(403,{error:'Not allowed'});
  if (path === 'checkout' && req.method === 'OPTIONS') return new Response(null,{status:204,headers:cors});
  if (req.method !== 'POST') return reply(405,{error:'Method not allowed'});
  if (!stripe) return reply(503,{error:'Custom monthly checkout is unavailable right now.'});
  if (path === 'webhook') {
    const signature=req.headers.get('stripe-signature');
    if (!signature) return reply(400,{error:'Missing signature'});
    let event;
    try {
      event=await stripe.webhooks.constructEventAsync(await body(req,262144),signature,secret,undefined,Stripe.createSubtleCryptoProvider());
    } catch { return reply(400,{error:'Invalid webhook'}); }
    const row=paidInvoice(event,live);
    if (!row) return reply(200,{received:true});
    const {error}=await db.from('dpw_monthly_paid_invoices').upsert(row,{onConflict:'live,invoice_id',ignoreDuplicates:true});
    if (error) return reply(503,{error:'Could not store invoice reference'});
    return reply(200,{received:true});
  }
  if (req.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') return reply(415,{error:'Expected JSON'});
  let input;
  try { input=parseRequest(JSON.parse(await body(req,1024))); } catch { return reply(400,{error:'Invalid request'}); }
  if (!input) return reply(400,{error:'Enter a monthly gift from $1 to $10,000 and confirm this is a new gift.'});
  try {
    const edgeIp=req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() ?? 'unknown';
    const {data: allowed,error}=await db.rpc('dpw_allow_monthly_checkout',{fingerprint:await ipDigest(edgeIp)});
    if (error) throw new Error('Rate check unavailable');
    if (!allowed) return reply(429,{error:'Too many attempts. Please wait a minute.'},{'Retry-After':'60'});
    const session=await stripe.checkout.sessions.create(checkoutParams(input,product,identifier),{
      idempotencyKey:'dpw-monthly-v1:'+input.attempt+':'+input.cents,
    });
    if (session.livemode !== live || session.mode !== 'subscription' || !trustedCheckout(session.url)) throw new Error('Wrong checkout session');
    return reply(200,{url:session.url});
  } catch { return reply(503,{error:'Could not open custom checkout. Try again or choose a preset amount.'}); }
});
