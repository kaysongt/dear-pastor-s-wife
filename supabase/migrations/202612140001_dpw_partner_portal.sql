-- Manage my partnership: partner mappings and self-service change records.
-- Additive only. No public, anon or signed-in client access: only the Edge Function's service role.

-- One row per verified partner, written by Cozy/DPW staff after checking the Stripe account.
create table public.dpw_partners (
  customer_id text primary key,
  subscription_id text unique not null,
  user_id uuid,
  email text check (email = lower(trim(email))),
  full_name text,
  verified boolean not null default false,
  verified_by text,
  verified_at timestamptz,
  check (not verified or (email is not null and user_id is not null and verified_by is not null and verified_at is not null))
);
create index dpw_partners_email on public.dpw_partners (email);
create index dpw_partners_user on public.dpw_partners (user_id);

-- Every preview and confirmation. 'review' = outcome uncertain, staff must reconcile with Stripe.
create table public.dpw_changes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  terms jsonb not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  state text not null default 'preview' check (state in ('preview', 'applying', 'review', 'scheduled')),
  applied_price text
);
-- At most one applied, applying or uncertain change per subscription renewal:
-- a second tab, second quote or repeated click cannot claim another.
create unique index dpw_one_change on public.dpw_changes ((terms ->> 'subscription'), (terms ->> 'renewal'))
  where state <> 'preview';

do $$
declare t text;
begin
  foreach t in array array['dpw_partners', 'dpw_changes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update on public.%I to service_role', t);
  end loop;
end $$;
