create table public.dpw_monthly_paid_invoices (
  live boolean not null,
  invoice_id text not null,
  subscription_id text not null,
  amount_cents integer not null check (amount_cents > 0),
  paid_at timestamptz not null,
  gift_kind text not null check (gift_kind in ('initial','renewal')),
  primary key (live, invoice_id)
);
create table public.dpw_monthly_rate_limits (
  scope text not null,
  minute_start timestamptz not null,
  attempts integer not null,
  primary key (scope, minute_start)
);
alter table public.dpw_monthly_paid_invoices enable row level security;
alter table public.dpw_monthly_rate_limits enable row level security;
revoke all on public.dpw_monthly_paid_invoices, public.dpw_monthly_rate_limits from public, anon, authenticated;
grant select, insert, update on public.dpw_monthly_paid_invoices to service_role;

create function public.dpw_allow_monthly_checkout(fingerprint text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  bucket timestamptz := date_trunc('minute', statement_timestamp());
  local_count integer;
  global_count integer;
begin
  if fingerprint is null or fingerprint !~ '^[a-f0-9]{64}$' then return false; end if;
  delete from public.dpw_monthly_rate_limits where minute_start < bucket - interval '1 day';
  insert into public.dpw_monthly_rate_limits as r (scope, minute_start, attempts)
    values ('global', bucket, 1)
    on conflict (scope, minute_start) do update set attempts = least(r.attempts + 1, 41)
    returning attempts into global_count;
  if global_count > 40 then return false; end if;
  insert into public.dpw_monthly_rate_limits as r (scope, minute_start, attempts)
    values (fingerprint, bucket, 1)
    on conflict (scope, minute_start) do update set attempts = least(r.attempts + 1, 7)
    returning attempts into local_count;
  return local_count <= 6;
end;
$$;
revoke all on function public.dpw_allow_monthly_checkout(text) from public, anon, authenticated;
grant execute on function public.dpw_allow_monthly_checkout(text) to service_role;
