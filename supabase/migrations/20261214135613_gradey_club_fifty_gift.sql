-- One gift per FIFTY member. Reopening an unspent gift returns the same
-- bearer code. Once used, only the timestamp remains on the giver's side.
create table public.club_gifts (
  giver_id uuid primary key references public.profiles(id) on delete cascade,
  code text unique,
  created_at timestamptz not null default now(),
  redeemed_at timestamptz,
  constraint gift_state check ((code is null) = (redeemed_at is not null))
);
alter table public.club_gifts enable row level security;
revoke all on public.club_gifts from public, anon, authenticated;
grant select, insert, update on public.club_gifts to service_role;

create function public.club_issue_gift(p_user_id uuid)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_code text;
begin
  if public.club_level(p_user_id) < 7 then
    raise exception 'club:gift_locked';
  end if;
  insert into public.club_gifts(giver_id, code)
  values (p_user_id, 'G50-' || upper(encode(extensions.gen_random_bytes(16), 'hex')))
  on conflict (giver_id) do nothing;

  select code into v_code from public.club_gifts where giver_id = p_user_id for update;
  if v_code is null then
    raise exception 'club:gift_used';
  end if;
  return v_code;
end;
$$;

create function public.club_claim_gift(p_user_id uuid, p_code text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_giver_id uuid;
  v_school_keys text[];
begin
  -- Another claim waits for the winner, then sees the cleared code.
  select gift.giver_id into v_giver_id
  from public.club_gifts as gift
  where gift.code = upper(btrim(p_code))
  for update;
  if not found or public.club_level(v_giver_id) < 7 then
    raise exception 'club:invalid_gift';
  end if;
  if v_giver_id = p_user_id then
    raise exception 'club:own_code';
  end if;

  -- Same lock as ordinary redemption. Gifts have no signup-age restriction.
  perform 1 from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'club:no_profile';
  end if;
  if public.club_level(p_user_id) > 0 or exists (
    select 1 from public.club_referrals where referee_id = p_user_id
  ) then
    raise exception 'club:already_joined';
  end if;

  select array_agg(
    account.school_identity_key
    order by (account.id = profile.active_school_account_id) desc, account.created_at
  )
  into v_school_keys
  from public.linked_accounts as account
  join public.profiles as profile on profile.id = account.user_id
  where account.user_id = p_user_id
    and account.provider in (
      'bakalari'::public.linked_account_provider,
      'eduPage'::public.linked_account_provider
    )
    and account.school_identity_key is not null;
  if v_school_keys is null then
    raise exception 'club:school_not_linked' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.club_referrals as referral
    where referral.school_identity_key = any(v_school_keys)
  ) then
    raise exception 'club:school_already_used' using errcode = 'P0001';
  end if;

  -- The same student on a second Apple ID can't give themself membership.
  if exists (
    select 1 from public.linked_accounts as account
    where account.user_id = v_giver_id
      and account.school_identity_key = any(v_school_keys)
  ) then
    raise exception 'club:own_code' using errcode = 'P0001';
  end if;

  -- A qualified incoming membership, with no outgoing credit or week of
  -- waiting. The existing unique keys protect both student and Gradey ID.
  begin
    insert into public.club_referrals
      (referrer_id, referee_id, school_identity_key, status, qualifies_at, qualified_at)
    values (null, p_user_id, v_school_keys[1], 'qualified', now(), now());
  exception when unique_violation then
    raise exception 'club:school_already_used';
  end;
  perform public.club_ensure_member(p_user_id);

  update public.club_gifts set code = null, redeemed_at = now()
  where giver_id = v_giver_id;
end;
$$;

revoke execute on function public.club_issue_gift(uuid) from public, anon, authenticated;
revoke execute on function public.club_claim_gift(uuid, text) from public, anon, authenticated;
grant execute on function public.club_issue_gift(uuid) to service_role;
grant execute on function public.club_claim_gift(uuid, text) to service_role;
