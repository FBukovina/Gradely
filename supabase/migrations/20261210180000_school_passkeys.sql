-- Gradey app: sign in to the school on a new device with a passkey.
--
-- A device that holds the school password signs in to the school by itself and
-- sends the server a separate Bakaláři token family (never the password). The
-- server keeps that family encrypted next to the passkey ("armed"). On a new
-- device the user signs in to Gradey ID and then with the passkey; the server
-- hands the token family over and forgets it. A device with the password arms
-- the passkey again with a fresh family. A daily keep-alive refreshes armed
-- families so they don't expire while nobody uses them.

-- The restore family is marked like the poller and web families are.
create or replace function public.sanitize_provider_secret(p_payload jsonb)
returns jsonb language plpgsql immutable security invoker set search_path = ''
as $$
declare
  v_result jsonb;
  v_edu jsonb;
  v_students jsonb;
  v_subjects jsonb;
  v_student_keys text[] := array['id', 'fullName', 'classID', 'className'];
begin
  -- Preserve APNs device tokens stored in encrypted_provider_secrets.
  if p_payload->>'provider' is null and jsonb_typeof(p_payload->'token') = 'string' then
    return public.provider_secret_strings(p_payload, array['token']);
  end if;
  if p_payload->>'provider' = 'stravaCZ' then
    return public.provider_secret_strings(p_payload,
      array['provider', 'serviceURL', 'sessionID', 'canteenNumber', 'username']);
  end if;
  v_result := public.provider_secret_strings(p_payload,
    array[
      'provider',
      'baseURL',
      'accessToken',
      'refreshToken',
      'tokenType',
      'expiresAt',
      'pollingSessionEstablishedAt',
      'webSessionEstablishedAt',
      'restoreSessionEstablishedAt'
    ]);
  if p_payload->>'provider' = 'eduPage' then
    v_edu := public.provider_secret_strings(p_payload->'eduPage', array['sessionID', 'username', 'gsecHash', 'userID']);
    if p_payload->'eduPage'->'activeStudent' is not null and p_payload->'eduPage'->'activeStudent' <> 'null'::jsonb then
      v_edu := v_edu || jsonb_build_object('activeStudent', public.provider_secret_strings(p_payload->'eduPage'->'activeStudent', v_student_keys));
    end if;
    select coalesce(jsonb_agg(public.provider_secret_strings(value, v_student_keys) order by ordinality), '[]'::jsonb)
    into v_students
    from jsonb_array_elements(case when jsonb_typeof(p_payload->'eduPage'->'linkedStudents') = 'array'
      then p_payload->'eduPage'->'linkedStudents' else '[]'::jsonb end) with ordinality;
    select coalesce(jsonb_agg(public.provider_secret_strings(value, array['id', 'name', 'shortName']) order by ordinality), '[]'::jsonb)
    into v_subjects
    from jsonb_array_elements(case when jsonb_typeof(p_payload->'eduPage'->'subjects') = 'array'
      then p_payload->'eduPage'->'subjects' else '[]'::jsonb end) with ordinality;
    v_result := v_result || jsonb_build_object('eduPage', v_edu || jsonb_build_object('linkedStudents', v_students, 'subjects', v_subjects));
  end if;
  return v_result;
end;
$$;

revoke execute on function public.sanitize_provider_secret(jsonb) from public, anon, authenticated;
grant execute on function public.sanitize_provider_secret(jsonb) to service_role;

create table if not exists public.school_passkeys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  -- One passkey per linked school account; unlinking the school drops it.
  linked_account_id uuid not null unique references public.linked_accounts(id) on delete cascade,
  credential_id text not null unique,
  public_key text not null,
  sign_count bigint not null default 0,
  transports text[] not null default '{}',
  webauthn_user_id text not null,
  device_type text,
  backed_up boolean not null default false,
  -- The parked token family. Null = used up or dropped; a device with the
  -- password arms it again.
  secret_id uuid references public.encrypted_provider_secrets(id) on delete set null,
  armed_at timestamptz,
  refreshed_at timestamptz,
  lease_until timestamptz,
  disarm_reason text,
  -- Last time one of the user's devices asked about its passkeys. Armed
  -- families of users who stop using Gradey are dropped after 180 days.
  checked_in_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create index if not exists school_passkeys_user_idx on public.school_passkeys (user_id);
create index if not exists school_passkeys_refresh_idx on public.school_passkeys (refreshed_at)
  where secret_id is not null;

create table if not exists public.school_passkey_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  challenge text not null,
  purpose text not null check (purpose in ('register', 'restore')),
  linked_account_id uuid references public.linked_accounts(id) on delete cascade,
  webauthn_user_id text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

create index if not exists school_passkey_challenges_expires_idx
  on public.school_passkey_challenges (expires_at);

alter table public.school_passkeys enable row level security;
alter table public.school_passkey_challenges enable row level security;
revoke all on public.school_passkeys from public, anon, authenticated;
revoke all on public.school_passkey_challenges from public, anon, authenticated;
grant select, insert, update, delete on public.school_passkeys to service_role;
grant select, insert, update, delete on public.school_passkey_challenges to service_role;

-- Whenever a parked family is replaced, handed over or its passkey removed,
-- its ciphertext goes too.
create or replace function public.drop_school_passkey_secret()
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

drop trigger if exists school_passkeys_drop_secret on public.school_passkeys;
create trigger school_passkeys_drop_secret
  after update of secret_id or delete on public.school_passkeys
  for each row execute function public.drop_school_passkey_secret();

-- Arms a passkey with a token family, only if it holds none. Returns false
-- when another device armed it first.
create or replace function public.arm_school_passkey(
  p_passkey_id uuid,
  p_user_id uuid,
  p_payload jsonb,
  p_key text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.school_passkeys%rowtype;
  v_secret_id uuid;
begin
  select * into v_row from public.school_passkeys
  where id = p_passkey_id and user_id = p_user_id
  for update;
  if not found or v_row.secret_id is not null then
    return false;
  end if;
  v_secret_id := public.store_provider_secret(p_user_id, p_payload, p_key);
  update public.school_passkeys
  set secret_id = v_secret_id,
      armed_at = now(),
      refreshed_at = now(),
      lease_until = null,
      disarm_reason = null,
      checked_in_at = now()
  where id = p_passkey_id;
  return true;
end;
$$;

-- Hands the parked family over: returns it decrypted and forgets it, in one
-- transaction. Null when nothing is parked; raises school_passkey_busy while
-- the keep-alive is refreshing it.
create or replace function public.take_school_passkey_secret(
  p_passkey_id uuid,
  p_user_id uuid,
  p_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.school_passkeys%rowtype;
  v_payload jsonb;
begin
  select * into v_row from public.school_passkeys
  where id = p_passkey_id and user_id = p_user_id
  for update;
  if not found or v_row.secret_id is null then
    return null;
  end if;
  if v_row.lease_until is not null and v_row.lease_until > now() then
    raise exception 'school_passkey_busy';
  end if;
  v_payload := public.read_provider_secret(v_row.secret_id, p_key);
  update public.school_passkeys
  set secret_id = null,
      armed_at = null,
      refreshed_at = null,
      lease_until = null,
      disarm_reason = 'restored',
      last_used_at = now(),
      checked_in_at = now()
  where id = p_passkey_id;
  return v_payload;
end;
$$;

-- Keep-alive: leases armed families that were last refreshed long enough ago.
create or replace function public.lease_school_passkey_refreshes(
  p_limit integer,
  p_refreshed_before timestamptz,
  p_lease_until timestamptz
)
returns table (passkey_id uuid, user_id uuid, secret_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  with leased as (
    update public.school_passkeys as passkey
    set lease_until = p_lease_until
    where passkey.id in (
      select candidate.id from public.school_passkeys as candidate
      where candidate.secret_id is not null
        and (candidate.lease_until is null or candidate.lease_until < now())
        and (candidate.refreshed_at is null or candidate.refreshed_at < p_refreshed_before)
      order by candidate.refreshed_at nulls first
      limit greatest(p_limit, 0)
      for update skip locked
    )
    returning passkey.id as leased_id, passkey.user_id as leased_user_id, passkey.secret_id as leased_secret_id
  )
  select leased.leased_id, leased.leased_user_id, leased.leased_secret_id from leased;
end;
$$;

-- Keep-alive: stores the refreshed family, only if the lease still holds and
-- the same family is still parked.
create or replace function public.finish_school_passkey_refresh(
  p_passkey_id uuid,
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
  v_row public.school_passkeys%rowtype;
begin
  select * into v_row from public.school_passkeys
  where id = p_passkey_id
  for update;
  if not found or v_row.secret_id is distinct from p_secret_id or v_row.lease_until is null then
    return false;
  end if;
  if not public.update_provider_secret(p_secret_id, v_row.user_id, p_payload, p_key) then
    return false;
  end if;
  update public.school_passkeys
  set refreshed_at = now(), lease_until = null
  where id = p_passkey_id;
  return true;
end;
$$;

-- Keep-alive: drops a family the school no longer accepts, or one nobody has
-- asked about for too long.
create or replace function public.disarm_school_passkey(
  p_passkey_id uuid,
  p_secret_id uuid,
  p_reason text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.school_passkeys
  set secret_id = null,
      armed_at = null,
      refreshed_at = null,
      lease_until = null,
      disarm_reason = left(coalesce(nullif(p_reason, ''), 'dropped'), 60)
  where id = p_passkey_id and secret_id = p_secret_id;
  return found;
end;
$$;

revoke execute on function public.drop_school_passkey_secret() from public, anon, authenticated;
revoke execute on function public.arm_school_passkey(uuid, uuid, jsonb, text) from public, anon, authenticated;
revoke execute on function public.take_school_passkey_secret(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.lease_school_passkey_refreshes(integer, timestamptz, timestamptz) from public, anon, authenticated;
revoke execute on function public.finish_school_passkey_refresh(uuid, uuid, jsonb, text) from public, anon, authenticated;
revoke execute on function public.disarm_school_passkey(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.arm_school_passkey(uuid, uuid, jsonb, text) to service_role;
grant execute on function public.take_school_passkey_secret(uuid, uuid, text) to service_role;
grant execute on function public.lease_school_passkey_refreshes(integer, timestamptz, timestamptz) to service_role;
grant execute on function public.finish_school_passkey_refresh(uuid, uuid, jsonb, text) to service_role;
grant execute on function public.disarm_school_passkey(uuid, uuid, text) to service_role;

-- Hourly keep-alive, same shape as the poller's cron job.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'gradey-keep-school-passkeys-alive') then
    perform cron.unschedule('gradey-keep-school-passkeys-alive');
  end if;
end
$$;

select cron.schedule(
  'gradey-keep-school-passkeys-alive',
  '17 * * * *',
  $command$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'gradey_project_url')
      || '/functions/v1/keep-school-passkeys-alive',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'gradey_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $command$
);

notify pgrst, 'reload schema';
