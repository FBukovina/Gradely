-- Gradey Club: friends invite each other with a personal six-character code.
--
-- A referral is recorded as soon as the invited friend, signed in with Gradey
-- ID and linked to a school account that has never been referred before,
-- enters a code. The reward comes a week later, and only if the friend still
-- has their Gradey ID and a linked school account by then. Both sides join
-- the Club; the app turns the number of qualified invites into levels.
--
-- Everything here is reached through the `club-referrals` Edge Function with
-- the service role. Clients get no table or function access.

create type public.club_referral_status as enum ('pending', 'qualified', 'void');

create table public.club_referral_codes (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  -- No I, O, 0 or 1, so a code read aloud or copied by hand can't be misread.
  code text not null unique check (code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  created_at timestamptz not null default now()
);

create table public.club_referrals (
  id uuid primary key default gen_random_uuid(),
  referrer_id uuid references public.profiles(id) on delete set null,
  referee_id uuid unique references public.profiles(id) on delete set null,
  -- One school account can be referred once, ever, so deleting and creating
  -- a Gradey ID again can't farm rewards. Only the one-way identity hash
  -- from school_account_identity_key() is kept, and it outlives both
  -- accounts on purpose.
  school_identity_key text not null unique,
  status public.club_referral_status not null default 'pending',
  created_at timestamptz not null default now(),
  qualifies_at timestamptz not null default now() + interval '7 days',
  qualified_at timestamptz,
  voided_at timestamptz,
  void_reason text
);

create index club_referrals_referrer_idx
  on public.club_referrals (referrer_id, created_at desc);

alter table public.club_referral_codes enable row level security;
alter table public.club_referrals enable row level security;
revoke all on public.club_referral_codes from public, anon, authenticated;
revoke all on public.club_referrals from public, anon, authenticated;

create or replace function public.club_generate_referral_code()
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea := extensions.gen_random_bytes(6);
  v_code text := '';
begin
  -- 256 is a multiple of 32, so every character is equally likely.
  for v_index in 0..5 loop
    v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, v_index) % 32) + 1, 1);
  end loop;
  return v_code;
end;
$$;

create or replace function public.club_ensure_referral_code(p_user_id uuid)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_code text;
begin
  select referral_code.code
  into v_code
  from public.club_referral_codes as referral_code
  where referral_code.user_id = p_user_id;
  if found then
    return v_code;
  end if;

  for v_attempt in 1..8 loop
    begin
      insert into public.club_referral_codes (user_id, code)
      values (p_user_id, public.club_generate_referral_code())
      returning code into v_code;
      return v_code;
    exception when unique_violation then
      -- Either the code collided or a parallel call already made this
      -- user's code.
      select referral_code.code
      into v_code
      from public.club_referral_codes as referral_code
      where referral_code.user_id = p_user_id;
      if found then
        return v_code;
      end if;
    end;
  end loop;

  raise exception 'could not allocate a Gradey Club code';
end;
$$;

-- Settles this user's referrals whose week is over, on either side. There's
-- no cron: whoever looks first settles them.
create or replace function public.club_settle_referrals(p_user_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  with due as (
    select
      referral.id,
      referral.referee_id is not null and exists (
        select 1
        from public.linked_accounts as account
        where account.user_id = referral.referee_id
          and account.provider in (
            'bakalari'::public.linked_account_provider,
            'eduPage'::public.linked_account_provider
          )
      ) as is_eligible,
      case
        when referral.referee_id is null then 'friend_deleted_account'
        else 'friend_unlinked_school'
      end as reason
    from public.club_referrals as referral
    where referral.status = 'pending'
      and referral.qualifies_at <= now()
      and (referral.referrer_id = p_user_id or referral.referee_id = p_user_id)
    for update of referral
  )
  update public.club_referrals as referral
  set
    status = case
      when due.is_eligible then 'qualified'::public.club_referral_status
      else 'void'::public.club_referral_status
    end,
    qualified_at = case when due.is_eligible then referral.qualifies_at end,
    voided_at = case when due.is_eligible then null else now() end,
    void_reason = case when due.is_eligible then null else due.reason end
  from due
  where referral.id = due.id;
end;
$$;

create or replace function public.club_referral_json(p_referral public.club_referrals)
returns jsonb
language sql
immutable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'status', p_referral.status,
    'joined_at', p_referral.created_at,
    'rewards_at', p_referral.qualifies_at
  );
$$;

create or replace function public.club_status(p_user_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_code text;
  v_profile_created_at timestamptz;
  v_invites jsonb;
  v_qualified integer;
  v_pending integer;
  v_joined jsonb;
  v_redeem_until timestamptz;
begin
  select profile.created_at
  into v_profile_created_at
  from public.profiles as profile
  where profile.id = p_user_id;
  if not found then
    raise exception 'club:no_profile' using errcode = 'P0001';
  end if;

  perform public.club_settle_referrals(p_user_id);
  v_code := public.club_ensure_referral_code(p_user_id);

  select
    count(*) filter (where referral.status = 'qualified'),
    count(*) filter (where referral.status = 'pending'),
    coalesce(
      jsonb_agg(public.club_referral_json(referral) order by referral.created_at desc)
        filter (where referral.status <> 'void'),
      '[]'::jsonb
    )
  into v_qualified, v_pending, v_invites
  from public.club_referrals as referral
  where referral.referrer_id = p_user_id;

  select public.club_referral_json(referral)
  into v_joined
  from public.club_referrals as referral
  where referral.referee_id = p_user_id;

  if v_joined is null then
    v_redeem_until := v_profile_created_at + interval '14 days';
  end if;

  return jsonb_build_object(
    'code', v_code,
    'qualified_invites', v_qualified,
    'pending_invites', v_pending,
    'invites', v_invites,
    'joined_via_invite', v_joined,
    'can_redeem', v_redeem_until is not null and now() < v_redeem_until,
    'redeem_until', v_redeem_until
  );
end;
$$;

create or replace function public.club_redeem_referral(p_user_id uuid, p_code text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_referrer_id uuid;
  v_profile_created_at timestamptz;
  v_school_keys text[];
  v_referral public.club_referrals%rowtype;
begin
  if v_code !~ '^[A-HJ-NP-Z2-9]{6}$' then
    raise exception 'club:invalid_code' using errcode = 'P0001';
  end if;

  select referral_code.user_id
  into v_referrer_id
  from public.club_referral_codes as referral_code
  where referral_code.code = v_code;
  if not found then
    raise exception 'club:invalid_code' using errcode = 'P0001';
  end if;
  if v_referrer_id = p_user_id then
    raise exception 'club:own_code' using errcode = 'P0001';
  end if;

  -- Locking the profile makes two redeems from the same user run one after
  -- the other.
  select profile.created_at
  into v_profile_created_at
  from public.profiles as profile
  where profile.id = p_user_id
  for update;
  if not found then
    raise exception 'club:no_profile' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.club_referrals as referral
    where referral.referee_id = p_user_id
  ) then
    raise exception 'club:already_joined' using errcode = 'P0001';
  end if;

  -- Invites are for new Gradey IDs, not for long-time users trading codes.
  if now() >= v_profile_created_at + interval '14 days' then
    raise exception 'club:too_late' using errcode = 'P0001';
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

  -- The same student on a second Apple ID can't invite themself.
  if exists (
    select 1 from public.linked_accounts as account
    where account.user_id = v_referrer_id
      and account.school_identity_key = any(v_school_keys)
  ) then
    raise exception 'club:own_code' using errcode = 'P0001';
  end if;

  begin
    insert into public.club_referrals (referrer_id, referee_id, school_identity_key)
    values (v_referrer_id, p_user_id, v_school_keys[1])
    returning * into v_referral;
  exception when unique_violation then
    raise exception 'club:school_already_used' using errcode = 'P0001';
  end;

  insert into public.account_audit_logs (user_id, event_name, metadata)
  values (p_user_id, 'club_joined_via_invite', '{}'::jsonb);

  return public.club_referral_json(v_referral);
end;
$$;

revoke execute on function public.club_generate_referral_code() from public, anon, authenticated;
revoke execute on function public.club_ensure_referral_code(uuid) from public, anon, authenticated;
revoke execute on function public.club_settle_referrals(uuid) from public, anon, authenticated;
revoke execute on function public.club_referral_json(public.club_referrals) from public, anon, authenticated;
revoke execute on function public.club_status(uuid) from public, anon, authenticated;
revoke execute on function public.club_redeem_referral(uuid, text) from public, anon, authenticated;

grant execute on function public.club_status(uuid) to service_role;
grant execute on function public.club_redeem_referral(uuid, text) to service_role;
grant execute on function public.club_generate_referral_code() to service_role;
grant execute on function public.club_ensure_referral_code(uuid) to service_role;
grant execute on function public.club_settle_referrals(uuid) to service_role;
grant execute on function public.club_referral_json(public.club_referrals) to service_role;
grant select, insert, update on public.club_referral_codes to service_role;
grant select, insert, update on public.club_referrals to service_role;
