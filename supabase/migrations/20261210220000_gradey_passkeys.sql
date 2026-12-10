-- One Gradey passkey per person, for the web and the app.
--
-- Until now a web passkey belonged to one browser (it only woke that browser's
-- sleeping session) and an app passkey belonged to one school account (it only
-- guarded the token family parked for a new device). Now a passkey belongs to
-- the person: whichever device made it, it signs in on the web and in the app.
--
-- * gradey_passkeys holds every passkey. Rows from web_passkeys and
--   school_passkeys are copied in; both old tables stay for a way back but the
--   code no longer reads them.
-- * school_sign_in_slots holds the parked token family ("waiting sign-in")
--   that a device with the school password prepares. Any passkey sign-in on a
--   new browser or device takes it; the password device parks a new one.
-- * web_sessions.browser_key_hash lets a passkey wake the sleeping session of
--   the browser it is used in, whichever passkey it is.
-- School passwords still never reach the server: slots hold token families only.

create table if not exists public.gradey_passkey_users (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  -- The WebAuthn user handle every new passkey of this person gets, so a
  -- passkey manager keeps one Gradey passkey instead of piling them up.
  webauthn_user_id text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.gradey_passkeys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  credential_id text not null unique,
  public_key text not null,
  sign_count bigint not null default 0,
  transports text[] not null default '{}',
  webauthn_user_id text not null,
  device_type text,
  backed_up boolean not null default false,
  created_from text not null check (created_from in ('web', 'app')),
  -- The browser a web passkey was saved in. Only a hint for which sleeping
  -- browser to wake; revoking that browser keeps the passkey.
  web_session_id uuid references public.web_sessions(id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create index if not exists gradey_passkeys_user_idx on public.gradey_passkeys (user_id);

create table if not exists public.school_sign_in_slots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  linked_account_id uuid not null unique references public.linked_accounts(id) on delete cascade,
  -- The parked token family. Null = used up or dropped; a device with the
  -- password parks a new one.
  secret_id uuid references public.encrypted_provider_secrets(id) on delete set null,
  armed_at timestamptz,
  refreshed_at timestamptz,
  lease_until timestamptz,
  disarm_reason text,
  -- Last time one of the user's devices checked in. Families of users who
  -- stop using Gradey are dropped after 180 days.
  checked_in_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create index if not exists school_sign_in_slots_user_idx on public.school_sign_in_slots (user_id);
create index if not exists school_sign_in_slots_refresh_idx on public.school_sign_in_slots (refreshed_at)
  where secret_id is not null;

alter table public.web_sessions add column if not exists browser_key_hash text;
create index if not exists web_sessions_browser_key_idx
  on public.web_sessions (user_id, browser_key_hash)
  where browser_key_hash is not null;

alter table public.gradey_passkey_users enable row level security;
alter table public.gradey_passkeys enable row level security;
alter table public.school_sign_in_slots enable row level security;
revoke all on public.gradey_passkey_users, public.gradey_passkeys, public.school_sign_in_slots
  from public, anon, authenticated;
grant select, insert, update, delete
  on public.gradey_passkey_users, public.gradey_passkeys, public.school_sign_in_slots
  to service_role;

-- Copy today's passkeys. Web ones keep their browser as the wake hint.
insert into public.gradey_passkeys (
  user_id, credential_id, public_key, sign_count, transports, webauthn_user_id,
  device_type, backed_up, created_from, web_session_id, created_at, last_used_at
)
select user_id, credential_id, public_key, sign_count, transports, webauthn_user_id,
  device_type, backed_up, 'web', web_session_id, created_at, last_used_at
from public.web_passkeys
on conflict (credential_id) do nothing;

insert into public.gradey_passkeys (
  user_id, credential_id, public_key, sign_count, transports, webauthn_user_id,
  device_type, backed_up, created_from, created_at, last_used_at
)
select user_id, credential_id, public_key, sign_count, transports, webauthn_user_id,
  device_type, backed_up, 'app', created_at, last_used_at
from public.school_passkeys
on conflict (credential_id) do nothing;

-- New passkeys reuse the handle of the person's newest one.
insert into public.gradey_passkey_users (user_id, webauthn_user_id)
select distinct on (user_id) user_id, webauthn_user_id
from public.gradey_passkeys
order by user_id, created_at desc
on conflict do nothing;

-- Move the parked families. The old table's trigger would delete a secret
-- whose reference changes, so it goes first.
drop trigger if exists school_passkeys_drop_secret on public.school_passkeys;

insert into public.school_sign_in_slots (
  user_id, linked_account_id, secret_id, armed_at, refreshed_at, disarm_reason,
  checked_in_at, created_at, last_used_at
)
select user_id, linked_account_id, secret_id, armed_at, refreshed_at, disarm_reason,
  checked_in_at, created_at, last_used_at
from public.school_passkeys
on conflict (linked_account_id) do nothing;

update public.school_passkeys set secret_id = null where secret_id is not null;

-- Whenever a parked family is replaced, handed over or its slot removed, its
-- ciphertext goes too.
create or replace function public.drop_school_sign_in_secret()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.secret_id is not null
    and (tg_op = 'DELETE' or new.secret_id is distinct from old.secret_id) then
    delete from public.encrypted_provider_secrets where id = old.secret_id;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists school_sign_in_slots_drop_secret on public.school_sign_in_slots;
create trigger school_sign_in_slots_drop_secret
  after update of secret_id or delete on public.school_sign_in_slots
  for each row execute function public.drop_school_sign_in_secret();

-- Revoking a browser no longer deletes passkeys: they belong to the person.
-- A revoked browser still never sleeps.
create or replace function public.drop_passkeys_of_revoked_web_session()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.revoked_at is not null and old.revoked_at is null then
    new.passkey_until := null;
  end if;
  return new;
end;
$$;

-- The new app can sign in to Gradey ID with a passkey alone: its challenges
-- have no user yet.
alter table public.school_passkey_challenges alter column user_id drop not null;
alter table public.school_passkey_challenges
  drop constraint if exists school_passkey_challenges_purpose_check;
alter table public.school_passkey_challenges
  add constraint school_passkey_challenges_purpose_check
  check (purpose in ('register', 'restore', 'login'));

-- Parks a token family for a school account of the user, only if none is
-- parked. False when the account isn't theirs or another device was first.
create or replace function public.arm_school_sign_in(
  p_user_id uuid,
  p_linked_account_id uuid,
  p_payload jsonb,
  p_key text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.school_sign_in_slots%rowtype;
  v_secret_id uuid;
begin
  if not exists (
    select 1 from public.linked_accounts
    where id = p_linked_account_id and user_id = p_user_id
  ) then
    return false;
  end if;
  insert into public.school_sign_in_slots (user_id, linked_account_id)
  values (p_user_id, p_linked_account_id)
  on conflict (linked_account_id) do nothing;
  select * into v_row from public.school_sign_in_slots
  where linked_account_id = p_linked_account_id and user_id = p_user_id
  for update;
  if not found or v_row.secret_id is not null then
    return false;
  end if;
  v_secret_id := public.store_provider_secret(p_user_id, p_payload, p_key);
  update public.school_sign_in_slots
  set secret_id = v_secret_id,
      armed_at = now(),
      refreshed_at = now(),
      lease_until = null,
      disarm_reason = null,
      checked_in_at = now()
  where id = v_row.id;
  return true;
end;
$$;

-- Hands the user's parked family over and forgets it, in one transaction:
-- {"linkedAccountId": ..., "payload": {...}}, or null when nothing is parked.
-- Raises school_sign_in_busy while the keep-alive is refreshing it.
create or replace function public.take_school_sign_in(
  p_user_id uuid,
  p_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.school_sign_in_slots%rowtype;
  v_payload jsonb;
begin
  select * into v_row from public.school_sign_in_slots
  where user_id = p_user_id and secret_id is not null
  order by armed_at desc nulls last
  limit 1
  for update;
  if not found then
    return null;
  end if;
  if v_row.lease_until is not null and v_row.lease_until > now() then
    raise exception 'school_sign_in_busy';
  end if;
  v_payload := public.read_provider_secret(v_row.secret_id, p_key);
  update public.school_sign_in_slots
  set secret_id = null,
      armed_at = null,
      refreshed_at = null,
      lease_until = null,
      disarm_reason = 'used',
      last_used_at = now(),
      checked_in_at = now()
  where id = v_row.id;
  return jsonb_build_object('linkedAccountId', v_row.linked_account_id, 'payload', v_payload);
end;
$$;

-- Keep-alive: leases parked families that were last refreshed long enough ago.
create or replace function public.lease_school_sign_in_refreshes(
  p_limit integer,
  p_refreshed_before timestamptz,
  p_lease_until timestamptz
)
returns table (slot_id uuid, user_id uuid, secret_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  with leased as (
    update public.school_sign_in_slots as slot
    set lease_until = p_lease_until
    where slot.id in (
      select candidate.id from public.school_sign_in_slots as candidate
      where candidate.secret_id is not null
        and (candidate.lease_until is null or candidate.lease_until < now())
        and (candidate.refreshed_at is null or candidate.refreshed_at < p_refreshed_before)
      order by candidate.refreshed_at nulls first
      limit greatest(p_limit, 0)
      for update skip locked
    )
    returning slot.id as leased_id, slot.user_id as leased_user_id, slot.secret_id as leased_secret_id
  )
  select leased.leased_id, leased.leased_user_id, leased.leased_secret_id from leased;
end;
$$;

-- Keep-alive: stores the refreshed family, only if the lease still holds and
-- the same family is still parked.
create or replace function public.finish_school_sign_in_refresh(
  p_slot_id uuid,
  p_secret_id uuid,
  p_payload jsonb,
  p_key text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.school_sign_in_slots%rowtype;
begin
  select * into v_row from public.school_sign_in_slots
  where id = p_slot_id
  for update;
  if not found or v_row.secret_id is distinct from p_secret_id or v_row.lease_until is null then
    return false;
  end if;
  if not public.update_provider_secret(p_secret_id, v_row.user_id, p_payload, p_key) then
    return false;
  end if;
  update public.school_sign_in_slots
  set refreshed_at = now(), lease_until = null
  where id = p_slot_id;
  return true;
end;
$$;

-- Keep-alive: drops a family the school no longer accepts, or one nobody has
-- asked about for too long.
create or replace function public.disarm_school_sign_in(
  p_slot_id uuid,
  p_secret_id uuid,
  p_reason text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.school_sign_in_slots
  set secret_id = null,
      armed_at = null,
      refreshed_at = null,
      lease_until = null,
      disarm_reason = left(coalesce(nullif(p_reason, ''), 'dropped'), 60)
  where id = p_slot_id and secret_id = p_secret_id;
  return found;
end;
$$;

revoke execute on function public.drop_school_sign_in_secret() from public, anon, authenticated;
revoke execute on function public.arm_school_sign_in(uuid, uuid, jsonb, text) from public, anon, authenticated;
revoke execute on function public.take_school_sign_in(uuid, text) from public, anon, authenticated;
revoke execute on function public.lease_school_sign_in_refreshes(integer, timestamptz, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.finish_school_sign_in_refresh(uuid, uuid, jsonb, text)
  from public, anon, authenticated;
revoke execute on function public.disarm_school_sign_in(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.arm_school_sign_in(uuid, uuid, jsonb, text) to service_role;
grant execute on function public.take_school_sign_in(uuid, text) to service_role;
grant execute on function public.lease_school_sign_in_refreshes(integer, timestamptz, timestamptz) to service_role;
grant execute on function public.finish_school_sign_in_refresh(uuid, uuid, jsonb, text) to service_role;
grant execute on function public.disarm_school_sign_in(uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';
