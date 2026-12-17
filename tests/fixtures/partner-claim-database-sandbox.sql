-- Test fixture only. No deployment migration imports this schema.
create schema claim_sandbox;
create table claim_sandbox.proofs (
  id uuid primary key,
  email text not null check (email = lower(trim(email))),
  code_mac bytea not null check (octet_length(code_mac) = 32),
  expires_at timestamptz not null,
  attempts_remaining int not null check (attempts_remaining between 0 and 5),
  redeemed_at timestamptz,
  finalized_at timestamptz
);

-- Digest is computed by the trusted adapter from the code and this challenge ID.
-- The transaction commits even for an incorrect code so the attempt is spent.
create function claim_sandbox.redeem(p_id uuid, p_code_mac bytea)
returns boolean language plpgsql set search_path = pg_catalog as $$
declare proof claim_sandbox.proofs%rowtype;
begin
  select * into proof from claim_sandbox.proofs where id = p_id for update;
  if not found or proof.redeemed_at is not null or proof.expires_at <= clock_timestamp()
    or proof.attempts_remaining < 1 then return false; end if;
  update claim_sandbox.proofs set attempts_remaining=attempts_remaining-1 where id=p_id;
  if proof.code_mac is distinct from p_code_mac then return false; end if;
  update claim_sandbox.proofs set redeemed_at=clock_timestamp() where id=p_id;
  return true;
end
$$;

-- Test-only identity fixture. Hosted integration must instead validate an Auth
-- identity and authoritative Stripe roster from trusted server-side evidence.
create table claim_sandbox.identities (
  user_id uuid primary key, email text not null, verified boolean not null, staff boolean not null
);

-- Serializes against normal mapping writes, including preexisting staff writes.
-- Every collision is rejected; an existing mapping is never overwritten.
create function claim_sandbox.bind(p_id uuid, p_user uuid, p_email text, p_customer text, p_sub text)
returns boolean language plpgsql set search_path = pg_catalog as $$
declare proof claim_sandbox.proofs%rowtype;
begin
  select * into proof from claim_sandbox.proofs where id=p_id for update;
  if not found or proof.finalized_at is not null or proof.redeemed_at is null
    or proof.expires_at <= clock_timestamp() or proof.email is distinct from p_email
    or p_customer is null or p_customer !~ '^cus_[A-Za-z0-9]+$'
    or p_sub is null or p_sub !~ '^sub_[A-Za-z0-9]+$' then return false; end if;
  if not exists (select 1 from claim_sandbox.identities
      where user_id=p_user and email=proof.email and verified and not staff)
    then return false; end if;

  lock table public.dpw_partners in share row exclusive mode;
  if exists (select 1 from public.dpw_partners where user_id=p_user or email=proof.email
      or customer_id=p_customer or subscription_id=p_sub) then return false; end if;

  insert into public.dpw_partners(customer_id,subscription_id,user_id,email,verified,verified_by,verified_at)
    values(p_customer,p_sub,p_user,proof.email,true,'sandbox_self_claim',clock_timestamp());
  update claim_sandbox.proofs set finalized_at=clock_timestamp() where id=p_id;
  return true;
end
$$;

revoke all on schema claim_sandbox from public, anon, authenticated;
revoke all on all functions in schema claim_sandbox from public, anon, authenticated;
