// Production steps for "Manage my partnership" on the DPW Giving Supabase project, run only by
// .github/workflows/partner-portal-production.yml (tag-triggered, dpw-production environment).
// The repository is public, so this prints only yes/no facts and names DPW itself chose (function
// and table names it created) — never keys, users, emails of donors or row data.
//
//   inspect  read-only: right project? portal tables/function present? Auth settings that matter
//   deploy   migration (only if the portal tables are absent), function, non-secret config; portal OFF
//   on|off   flip DPW_PASSWORD_PORTAL (on requires the live key secret to exist)
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const env = process.env;
const ref = env.DPW_SUPABASE_REF ?? '';
const token = env.SUPABASE_ACCESS_TOKEN ?? '';
if (!/^[a-z]{20}$/.test(ref)) throw new Error('DPW_SUPABASE_REF must be the 20-letter project ref');
if (!token) throw new Error('SUPABASE_ACCESS_TOKEN missing');
const ORIGIN = 'https://dearpastorswife.org';
const RETURN_URL = ORIGIN + '/partner-sign-in.html';
// Live Stripe configuration (IDs only, read from DPW's live payment links 2026-12-14).
const LIVE = {
  DPW_PORTAL_ORIGIN: ORIGIN,
  // Products a partner's current gift may be on: the nine monthly presets + three older $25 products.
  DPW_PRODUCTS: [
    'prod_Upht30pL78Z0cx', 'prod_UphuZetwcb0E8n', 'prod_UszRIpTr8wZbNb', 'prod_Uphv6aWhtJL3v5', 'prod_UphvYuMMj8aqyA',
    'prod_UszO6KgSW8GcAu', 'prod_UtNJ2IEIpKtswG', 'prod_UtNObCmuFAGuS0', 'prod_UtNQ4JqWFY03IO',
    'prod_UbROJr4vU1s2Uk', 'prod_UbRPQ8wCCh8BLt', 'prod_UbSC0jCD9R5P3C',
  ].join(','),
  // A new amount goes on the product named for it, so receipts read "Monthly Partnership — $X/month".
  DPW_AMOUNT_PRODUCTS: [
    '2500:prod_Upht30pL78Z0cx', '5000:prod_UphuZetwcb0E8n', '7500:prod_UszRIpTr8wZbNb', '10000:prod_Uphv6aWhtJL3v5',
    '25000:prod_UphvYuMMj8aqyA', '50000:prod_UszO6KgSW8GcAu', '75000:prod_UtNJ2IEIpKtswG',
    '100000:prod_UtNObCmuFAGuS0', '250000:prod_UtNQ4JqWFY03IO',
  ].join(','),
};

async function api(path, init = {}) {
  const r = await fetch(`https://api.supabase.com/v1/projects/${ref}${path}`, {
    ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init.headers },
  });
  if (!r.ok) throw new Error(`Supabase API ${init.method ?? 'GET'} ${path.split('?')[0]} → ${r.status}`);
  return r.status === 204 ? null : r.json();
}
const sql = (query) => api('/database/query', { method: 'POST', body: JSON.stringify({ query }) });
const fact = (label, value) => console.log(`${String(label).padEnd(46)} ${value}`);

async function inspect() {
  const project = await api('');
  fact('project name', project.name);
  fact('project status', project.status);
  if (/cozy\s*hub/i.test(project.name)) throw new Error('This is Cozy Hub, not DPW Giving. Stop.');
  const tables = await sql(`select c.relname as name, c.relrowsecurity as rls,
      (select count(*) from information_schema.columns k where k.table_schema='public' and k.table_name=c.relname)::int as columns
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind='r' and c.relname like 'dpw\\_%' order by 1`);
  fact('public dpw_* tables', tables.length ? tables.map((t) => `${t.name}(${t.columns} cols, rls ${t.rls ? 'on' : 'OFF'})`).join(', ') : 'none');
  for (const name of ['dpw_partners', 'dpw_changes']) {
    const t = tables.find((x) => x.name === name);
    if (!t) continue;
    const cols = await sql(`select column_name from information_schema.columns where table_schema='public' and table_name='${name}' order by ordinal_position`);
    fact(`${name} columns`, cols.map((c) => c.column_name).join(','));
  }
  const [{ users, staff }] = await sql(`select count(*)::int as users,
      count(*) filter (where raw_app_meta_data ? 'dpw_role')::int as staff from auth.users`);
  fact('auth users (count only)', `${users} (with dpw_role: ${staff})`);
  const auth = await api('/config/auth');
  fact('public sign-up', auth.disable_signup ? 'off' : 'ON');
  fact('site URL', auth.site_url);
  fact('portal return URL allowed', String((auth.uri_allow_list ?? '').split(',').map((u) => u.trim()).includes(RETURN_URL)));
  fact('minimum password length', auth.password_min_length);
  fact('custom SMTP configured', String(Boolean(auth.smtp_host)));
  fact('sender address', auth.smtp_admin_email ?? '(Supabase default sender)');
  fact('sender name', auth.smtp_sender_name ?? '');
  fact('email link expiry (s)', auth.mailer_otp_exp);
  fact('recovery template', /TokenHash/.test(auth.mailer_templates_recovery_content ?? '') ? 'token_hash link' : (auth.mailer_templates_recovery_content ? 'custom (default-style link)' : 'Supabase default'));
  fact('invite template', /TokenHash/.test(auth.mailer_templates_invite_content ?? '') ? 'token_hash link' : (auth.mailer_templates_invite_content ? 'custom (default-style link)' : 'Supabase default'));
  fact('other sign-in providers enabled', Object.entries(auth).filter(([k, v]) => /^external_.+_enabled$/.test(k) && k !== 'external_email_enabled' && v === true).map(([k]) => k.slice(9, -8)).join(',') || 'none');
  const fns = await api('/functions');
  fact('edge functions', fns.map((f) => `${f.slug}${f.verify_jwt ? '' : ' (no JWT check)'}`).join(', ') || 'none');
  const secrets = await api('/secrets');
  const names = secrets.map((s) => s.name).filter((n) => n.startsWith('DPW_'));
  fact('DPW_* function secrets present', names.join(', ') || 'none');
  return { tables, auth, secrets: names, fns };
}

async function deploy() {
  const state = await inspect();
  const have = state.tables.map((t) => t.name);
  if (!have.includes('dpw_partners') && !have.includes('dpw_changes')) {
    const migration = await readFile(new URL('../supabase/migrations/202612140001_dpw_partner_portal.sql', import.meta.url), 'utf8');
    await sql(`begin;\n${migration}\ncommit;`);
    fact('migration', 'applied (dpw_partners, dpw_changes created)');
  } else {
    // Never drop or overwrite: an existing table must already have every column the portal uses.
    const need = { dpw_partners: ['customer_id', 'subscription_id', 'user_id', 'email', 'verified'], dpw_changes: ['id', 'user_id', 'terms', 'expires_at', 'state', 'applied_price'] };
    for (const [name, cols] of Object.entries(need)) {
      const got = (await sql(`select column_name from information_schema.columns where table_schema='public' and table_name='${name}'`)).map((c) => c.column_name);
      const missing = cols.filter((c) => !got.includes(c));
      if (missing.length) throw new Error(`${name} exists without ${missing.join(',')}: needs a reviewed additive migration, nothing applied`);
    }
    const [{ idx }] = await sql(`select count(*)::int as idx from pg_indexes where schemaname='public' and indexname='dpw_one_change'`);
    if (!idx) throw new Error('dpw_one_change index missing on the existing dpw_changes: nothing applied');
    fact('migration', 'tables already present with the needed columns; nothing applied');
  }
  execFileSync('supabase', ['functions', 'deploy', 'dpw-password-portal', '--project-ref', ref, '--use-api'], { stdio: ['ignore', 'ignore', 'inherit'] });
  fact('function', 'dpw-password-portal deployed (JWT verification on)');
  const values = { ...LIVE, DPW_PASSWORD_PORTAL: state.secrets.includes('DPW_PASSWORD_PORTAL') ? undefined : 'off' };
  const pairs = Object.entries(values).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${v}`);
  execFileSync('supabase', ['secrets', 'set', ...pairs, '--project-ref', ref], { stdio: ['ignore', 'ignore', 'inherit'] });
  fact('non-secret config set', pairs.map((p) => p.split('=')[0]).join(', '));
  // Additive and partner-only: allow the exact return URL. Project-wide settings (sign-up, password
  // length, templates) change only when DPW_AUTH_CHANGES=approved after reading the inspect output.
  const allow = (state.auth.uri_allow_list ?? '').split(',').map((u) => u.trim()).filter(Boolean);
  const patch = {};
  if (!allow.includes(RETURN_URL)) patch.uri_allow_list = [...allow, RETURN_URL].join(',');
  if (env.DPW_AUTH_CHANGES === 'approved') {
    Object.assign(patch, { disable_signup: true, password_min_length: Math.max(12, state.auth.password_min_length ?? 0), mailer_otp_exp: 3600 });
    if (env.DPW_AUTH_TEMPLATES === 'approved') {
      patch.mailer_subjects_invite = "Your Dear Pastor's Wife partner account";
      patch.mailer_templates_invite_content = (await readFile(new URL('../supabase/templates/invite.html', import.meta.url), 'utf8')).replaceAll('{{ .SiteURL }}', ORIGIN);
      patch.mailer_subjects_recovery = "Reset your Dear Pastor's Wife partner password";
      patch.mailer_templates_recovery_content = (await readFile(new URL('../supabase/templates/recovery.html', import.meta.url), 'utf8')).replaceAll('{{ .SiteURL }}', ORIGIN);
    }
  }
  if (Object.keys(patch).length) await api('/config/auth', { method: 'PATCH', body: JSON.stringify(patch) });
  fact('auth settings changed', Object.keys(patch).join(', ') || 'none');
}

async function flip(on) {
  const names = (await api('/secrets')).map((s) => s.name);
  if (on && !names.includes('DPW_PORTAL_LIVE_KEY')) throw new Error('DPW_PORTAL_LIVE_KEY is not set in the project secrets: portal left off');
  execFileSync('supabase', ['secrets', 'set', `DPW_PASSWORD_PORTAL=${on ? 'live' : 'off'}`, '--project-ref', ref], { stdio: ['ignore', 'ignore', 'inherit'] });
  fact('DPW_PASSWORD_PORTAL', on ? 'live' : 'off');
}

const mode = process.argv[2];
const jobs = { inspect, deploy, on: () => flip(true), off: () => flip(false) };
if (!jobs[mode]) { console.error('usage: inspect|deploy|on|off'); process.exit(2); }
jobs[mode]().catch((e) => { console.error('FAIL', String(e?.message ?? e).replace(/sbp_[A-Za-z0-9]+/g, '[token]')); process.exitCode = 1; });
