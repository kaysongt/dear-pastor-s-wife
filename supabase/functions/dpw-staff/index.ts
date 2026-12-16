import { createClient } from 'npm:@supabase/supabase-js@2';
import { staffAllowed } from './auth.mjs';
const env = (key: string) => Deno.env.get(key) ?? '';
const origin = 'https://dearpastorswife.org';
const cors = {'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'authorization, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS','Cache-Control':'no-store','Vary':'Origin'};
Deno.serve(async req => {
  if (env('DPW_STAFF_READONLY') !== 'true' || req.headers.get('Origin') !== origin) return new Response(null,{status:404});
  if (req.method === 'OPTIONS') return new Response(null,{status:204,headers:cors});
  if (req.method !== 'POST') return new Response(null,{status:405,headers:cors});
  const token = req.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9._-]{20,8192})$/)?.[1];
  if (!token) return new Response(null,{status:403,headers:cors});
  try {
    const db = createClient(env('SUPABASE_URL'),env('SUPABASE_SERVICE_ROLE_KEY'),{auth:{persistSession:false,autoRefreshToken:false}});
    const { data, error } = await db.auth.getUser(token);
    if (error || !staffAllowed(data.user,env('DPW_STAFF_USER_IDS'))) return new Response(null,{status:403,headers:cors});
    const { count, error: countError } = await db.from('dpw_partners').select('user_id',{count:'exact',head:true}).eq('verified',true);
    if (countError || !Number.isSafeInteger(count)) throw new Error('Unavailable');
    return Response.json({ verifiedPartnerCount: count },{headers:cors});
  } catch {
    return new Response(null,{status:503,headers:cors});
  }
});
