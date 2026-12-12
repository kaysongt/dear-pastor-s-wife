-- Additive pilot tables. No public or direct authenticated client access.
create table public.dpw_partners (
 customer_id text primary key, subscription_id text unique not null,
 user_id uuid, email text check(email=lower(trim(email))), full_name text, verified boolean not null default false,
 tags text[] not null default '{}', commitment integer check(commitment>0),
 frequency text not null default 'monthly' check(frequency in ('monthly','annual')),
 check(not verified or (email=lower(trim(email)) and email is not null and user_id is not null))
);
create index dpw_email on public.dpw_partners(lower(email));
create table public.dpw_sessions (
 token_hash text primary key, user_id uuid not null, expires_at timestamptz not null
);
create table public.dpw_changes (
 id uuid primary key default gen_random_uuid(), user_id uuid not null, terms jsonb not null,
 expires_at timestamptz not null, state text not null default 'preview' check(state in ('preview','applying','review','scheduled')),
 schedule_id text
);
create unique index dpw_one_change on public.dpw_changes ((terms->>'subscription'),(terms->>'renewal'))
 where state <> 'preview';
create table public.dpw_bookings (
 id uuid primary key default gen_random_uuid(), received_at timestamptz not null default now(),
 name text not null, organization text not null, event text not null, date date not null, message text not null, email text not null
);
create table public.dpw_activity (
 live boolean not null, reference text not null, customer_id text not null, invoice text not null,
 kind text not null check(kind in ('pending','failed','paid','refund')),
 cents integer not null check(cents>0), occurred_at timestamptz not null,
 evidence jsonb not null, missing text[] not null default '{}', exported_at timestamptz,
 primary key (live, reference)
);
create unique index dpw_paid_once on public.dpw_activity(live, invoice) where kind='paid';
create table public.dpw_suppressions (
 email text primary key check(email=lower(trim(email))), suppressed_at timestamptz not null default now()
);
do $$
declare t text;
begin
 foreach t in array array['dpw_partners','dpw_sessions','dpw_changes','dpw_bookings','dpw_activity','dpw_suppressions']
 loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public, anon, authenticated',t);
  execute format('grant select,insert,update on public.%I to service_role',t);
 end loop;
end $$;

-- Concurrent tabs share one open checkout attempt per authenticated donor.
create table public.dpw_checkout_claims (
 user_id uuid primary key, attempt uuid unique not null, cents integer not null,
 expires_at timestamptz not null
);
alter table public.dpw_checkout_claims enable row level security;
revoke all on public.dpw_checkout_claims from public,anon,authenticated;
create function public.dpw_claim_checkout(donor uuid, request_id uuid, amount integer)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 insert into public.dpw_checkout_claims as c values (donor,request_id,amount,now()+interval '25 hours')
 on conflict (user_id) do update set attempt=excluded.attempt,cents=excluded.cents,expires_at=excluded.expires_at
 where c.expires_at<=now();
 return exists(select 1 from public.dpw_checkout_claims where user_id=donor and attempt=request_id and cents=amount and expires_at>now()+interval '24 hours');
end;
$$;
revoke all on function public.dpw_claim_checkout(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.dpw_claim_checkout(uuid,uuid,integer) to service_role;
