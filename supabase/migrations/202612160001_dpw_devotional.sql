begin;
insert into storage.buckets(id,name,public)
values ('dpw-devotional-private','dpw-devotional-private',false)
on conflict (id) do nothing;
do $$ begin
 if exists(select 1 from storage.buckets where id='dpw-devotional-private' and public) then
   raise exception 'Devotional storage must be private';
 end if;
end $$;
create table public.dpw_devotional_deliveries (
  order_id text primary key,
  first_claimed_at timestamptz not null default now(),
  sent_at timestamptz,
  lease_id uuid,
  lease_until timestamptz
);
alter table public.dpw_devotional_deliveries enable row level security;
revoke all on public.dpw_devotional_deliveries from public, anon, authenticated;
create function public.dpw_devotional_claim(p_order text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.dpw_devotional_deliveries%rowtype;
begin
 insert into public.dpw_devotional_deliveries(order_id) values(p_order) on conflict do nothing;
 select * into r from public.dpw_devotional_deliveries where order_id=p_order for update;
 if r.sent_at is not null then return '{"state":"sent"}'; end if;
 -- Keep automatic retries inside Resend's documented 24-hour idempotency window.
 if now() >= r.first_claimed_at + interval '23 hours' then return '{"state":"review"}'; end if;
 if r.lease_until > now() then return '{"state":"busy"}'; end if;
 update public.dpw_devotional_deliveries set lease_id=gen_random_uuid(),lease_until=now()+interval '2 minutes'
 where order_id=p_order returning * into r;
 return jsonb_build_object('state','claimed','lease_id',r.lease_id,'first_claimed_at',r.first_claimed_at);
end $$;
create function public.dpw_devotional_finish(p_order text,p_lease uuid,p_outcome text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_outcome not in ('sent','retry') then raise exception 'Invalid outcome'; end if;
 update public.dpw_devotional_deliveries set
 sent_at=case when p_outcome='sent' then now() else null end,lease_id=null,lease_until=null
 where order_id=p_order and lease_id=p_lease and sent_at is null;
 return found;
end $$;
revoke all on function public.dpw_devotional_claim(text) from public,anon,authenticated;
revoke all on function public.dpw_devotional_finish(text,uuid,text) from public,anon,authenticated;
grant execute on function public.dpw_devotional_claim(text) to service_role;
grant execute on function public.dpw_devotional_finish(text,uuid,text) to service_role;
commit;
