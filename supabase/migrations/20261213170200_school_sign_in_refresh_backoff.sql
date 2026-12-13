-- Keep-alive backoff for parked school sign-ins. A family whose school didn't
-- answer used to keep its old refreshed_at and lead the queue again the next
-- hour, so a few slow school servers could use up every run. Now each failure
-- in a row is counted, the family waits longer before the next try, and the
-- keep-alive drops it after too many. Failing families also sort behind the
-- healthy ones that are due.

alter table public.school_sign_in_slots
  add column if not exists failed_refreshes integer not null default 0,
  add column if not exists next_refresh_at timestamptz;

-- A newly parked, handed-over or dropped family starts with a clean record.
create or replace function public.reset_school_sign_in_refresh_failures()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.secret_id is distinct from old.secret_id then
    new.failed_refreshes := 0;
    new.next_refresh_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists school_sign_in_slots_reset_refresh_failures on public.school_sign_in_slots;
create trigger school_sign_in_slots_reset_refresh_failures
  before update of secret_id on public.school_sign_in_slots
  for each row execute function public.reset_school_sign_in_refresh_failures();

-- The result now carries failed_refreshes, so the function is replaced.
drop function if exists public.lease_school_sign_in_refreshes(integer, timestamptz, timestamptz);
create function public.lease_school_sign_in_refreshes(
  p_limit integer,
  p_refreshed_before timestamptz,
  p_lease_until timestamptz
)
returns table (slot_id uuid, user_id uuid, secret_id uuid, failed_refreshes integer)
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
        and (candidate.next_refresh_at is null or candidate.next_refresh_at <= now())
        and (candidate.refreshed_at is null or candidate.refreshed_at < p_refreshed_before)
      order by greatest(candidate.refreshed_at, candidate.next_refresh_at) nulls first
      limit greatest(p_limit, 0)
      for update skip locked
    )
    returning slot.id as leased_id, slot.user_id as leased_user_id, slot.secret_id as leased_secret_id,
      slot.failed_refreshes as leased_failed_refreshes
  )
  select leased.leased_id, leased.leased_user_id, leased.leased_secret_id, leased.leased_failed_refreshes
  from leased;
end;
$$;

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
  set refreshed_at = now(), lease_until = null, failed_refreshes = 0, next_refresh_at = null
  where id = p_slot_id;
  return true;
end;
$$;

-- Keep-alive: the school didn't answer. Counts the failure and leaves the
-- family alone until p_retry_at, only while the same family is still leased.
create or replace function public.postpone_school_sign_in_refresh(
  p_slot_id uuid,
  p_secret_id uuid,
  p_retry_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.school_sign_in_slots
  set failed_refreshes = failed_refreshes + 1,
      next_refresh_at = p_retry_at,
      lease_until = null
  where id = p_slot_id and secret_id = p_secret_id and lease_until is not null;
  return found;
end;
$$;

revoke execute on function public.reset_school_sign_in_refresh_failures() from public, anon, authenticated;
revoke execute on function public.lease_school_sign_in_refreshes(integer, timestamptz, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.finish_school_sign_in_refresh(uuid, uuid, jsonb, text)
  from public, anon, authenticated;
revoke execute on function public.postpone_school_sign_in_refresh(uuid, uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.lease_school_sign_in_refreshes(integer, timestamptz, timestamptz) to service_role;
grant execute on function public.finish_school_sign_in_refresh(uuid, uuid, jsonb, text) to service_role;
grant execute on function public.postpone_school_sign_in_refresh(uuid, uuid, timestamptz) to service_role;

notify pgrst, 'reload schema';
