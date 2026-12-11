-- Gradey Club rewards: member cards with a number, founding members, a
-- limited Club app icon every month, and Club notifications.
--
-- Builds on 20261201090000_gradey_club_referrals. Levels stay counted from
-- qualified referrals (1, 3 and 5 friends); what's new is a row per member,
-- created the moment someone first reaches level 1, which keeps their
-- number, when they joined and whether they're a founding member.
--
-- Like the referrals, everything is reached through Edge Functions with the
-- service role. Clients get no table or function access.

-- One row of Club settings.
create table public.club_config (
  id boolean primary key default true check (id),
  -- Someone whose first qualifying referral was recorded (the code entered)
  -- before this moment is a founding member. Null until it's set at launch,
  -- so everyone who joins until then is one.
  founding_until timestamptz
);

insert into public.club_config (id) values (true);

create sequence public.club_member_number_seq;

create table public.club_members (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  member_number integer not null unique default nextval('public.club_member_number_seq'),
  member_since timestamptz not null default now(),
  founding boolean not null default false
);

alter sequence public.club_member_number_seq owned by public.club_members.member_number;

-- The monthly Club icons. The app ships the art and shows the ones it
-- knows; the dates live here so a drop can move without an app update.
create table public.club_drops (
  id text primary key check (id ~ '^[a-z][a-z0-9-]{1,31}$'),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  check (ends_at > starts_at)
);

create table public.club_drop_claims (
  user_id uuid not null references public.profiles(id) on delete cascade,
  drop_id text not null references public.club_drops(id) on update cascade,
  claimed_at timestamptz not null default now(),
  primary key (user_id, drop_id)
);

-- Which Club notifications someone wants. Without a row: friends on, new
-- monthly icons off (those are only sent after an opt-in).
create table public.club_preferences (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  friend_notifications boolean not null default true,
  drop_notifications boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Outbox for Club push notifications, sent by the `club-notifications`
-- function. `invite_redeemed`: a friend entered your code. `level`: you
-- reached a level (1 = you're in). `friend_joined`: another friend's week is
-- over but your level stays. `drop`: this month's icon is out.
create table public.club_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('invite_redeemed', 'level', 'friend_joined', 'drop')),
  level smallint,
  drop_id text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  attempts smallint not null default 0,
  last_error text
);

create unique index club_notifications_level_once
  on public.club_notifications (user_id, level) where kind = 'level';
create unique index club_notifications_drop_once
  on public.club_notifications (user_id, drop_id) where kind = 'drop';
create index club_notifications_unsent_idx
  on public.club_notifications (created_at) where sent_at is null;

alter table public.club_config enable row level security;
alter table public.club_members enable row level security;
alter table public.club_drops enable row level security;
alter table public.club_drop_claims enable row level security;
alter table public.club_preferences enable row level security;
alter table public.club_notifications enable row level security;
revoke all on public.club_config from public, anon, authenticated;
revoke all on public.club_members from public, anon, authenticated;
revoke all on public.club_drops from public, anon, authenticated;
revoke all on public.club_drop_claims from public, anon, authenticated;
revoke all on public.club_preferences from public, anon, authenticated;
revoke all on public.club_notifications from public, anon, authenticated;
revoke all on sequence public.club_member_number_seq from public, anon, authenticated;

-- The first six drops, one a month from January 2027 (Prague time). Move them
-- with an update if Club launches later.
insert into public.club_drops (id, starts_at, ends_at) values
  ('frost', '2027-01-01 00:00 Europe/Prague', '2027-02-01 00:00 Europe/Prague'),
  ('hearts', '2027-02-01 00:00 Europe/Prague', '2027-03-01 00:00 Europe/Prague'),
  ('spring', '2027-03-01 00:00 Europe/Prague', '2027-04-01 00:00 Europe/Prague'),
  ('glitch', '2027-04-01 00:00 Europe/Prague', '2027-05-01 00:00 Europe/Prague'),
  ('graduation', '2027-05-01 00:00 Europe/Prague', '2027-06-01 00:00 Europe/Prague'),
  ('summer', '2027-06-01 00:00 Europe/Prague', '2027-07-01 00:00 Europe/Prague');

-- The level from qualified referrals: 1, 3 and 5 invited friends give 1, 2
-- and 3, and joining through a friend's invite gives 1. Keep in step with
-- `GradeyClub.levelThresholds` in the app.
create or replace function public.club_level(p_user_id uuid)
returns integer
language sql
stable
security invoker
set search_path = ''
as $$
  select greatest(
    case
      when count(*) filter (where referral.referrer_id = p_user_id and referral.status = 'qualified') >= 5 then 3
      when count(*) filter (where referral.referrer_id = p_user_id and referral.status = 'qualified') >= 3 then 2
      when count(*) filter (where referral.referrer_id = p_user_id and referral.status = 'qualified') >= 1 then 1
      else 0
    end,
    case
      when coalesce(bool_or(referral.referee_id = p_user_id and referral.status = 'qualified'), false) then 1
      else 0
    end
  )
  from public.club_referrals as referral
  where referral.referrer_id = p_user_id or referral.referee_id = p_user_id;
$$;

-- Gives a member their row (number, date, founding) once they're at level 1.
create or replace function public.club_ensure_member(p_user_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_founding_until timestamptz;
begin
  if exists (select 1 from public.club_members as member where member.user_id = p_user_id) then
    return;
  end if;
  if public.club_level(p_user_id) < 1 then
    return;
  end if;

  select config.founding_until into v_founding_until from public.club_config as config where config.id;

  insert into public.club_members (user_id, member_since, founding)
  select
    p_user_id,
    coalesce(min(referral.qualified_at), now()),
    coalesce(bool_or(v_founding_until is null or referral.created_at < v_founding_until), false)
  from public.club_referrals as referral
  where referral.status = 'qualified'
    and (referral.referrer_id = p_user_id or referral.referee_id = p_user_id)
  on conflict (user_id) do nothing;
end;
$$;

-- Settles referrals whose week is over: one user's (either side), or
-- everyone's with null. New members get their row, and everyone whose level
-- went up, or who got another friend in, gets a notification queued.
create or replace function public.club_settle(p_user_id uuid default null)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_users uuid[];
  v_levels_before jsonb := '{}'::jsonb;
  v_user uuid;
  v_before integer;
  v_after integer;
  v_qualified_referrers uuid[];
  v_settled integer;
begin
  select array_agg(distinct side.user_id)
  into v_users
  from public.club_referrals as referral
  cross join lateral unnest(array[referral.referrer_id, referral.referee_id]) as side(user_id)
  where referral.status = 'pending'
    and referral.qualifies_at <= now()
    and (p_user_id is null or referral.referrer_id = p_user_id or referral.referee_id = p_user_id)
    and side.user_id is not null;
  if v_users is null then
    return 0;
  end if;

  foreach v_user in array v_users loop
    v_levels_before := v_levels_before || jsonb_build_object(v_user::text, public.club_level(v_user));
  end loop;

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
      and (p_user_id is null or referral.referrer_id = p_user_id or referral.referee_id = p_user_id)
    for update of referral
  ),
  settled as (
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
    where referral.id = due.id
    returning referral.referrer_id, referral.status
  )
  select
    count(*),
    array_agg(settled.referrer_id) filter (where settled.status = 'qualified' and settled.referrer_id is not null)
  into v_settled, v_qualified_referrers
  from settled;

  -- Oldest qualification first, so member numbers follow who was in first.
  for v_user in
    select user_id
    from unnest(v_users) as affected(user_id)
    order by (
      select min(referral.qualifies_at)
      from public.club_referrals as referral
      where referral.status = 'qualified'
        and (referral.referrer_id = affected.user_id or referral.referee_id = affected.user_id)
    ) nulls last
  loop
    v_before := coalesce((v_levels_before ->> v_user::text)::integer, 0);
    v_after := public.club_level(v_user);
    perform public.club_ensure_member(v_user);
    if v_after > v_before then
      insert into public.club_notifications (user_id, kind, level)
      values (v_user, 'level', v_after)
      on conflict do nothing;
    elsif v_user = any(coalesce(v_qualified_referrers, '{}'::uuid[])) then
      insert into public.club_notifications (user_id, kind, level)
      values (v_user, 'friend_joined', v_after);
    end if;
  end loop;

  return v_settled;
end;
$$;

-- The old name, kept for anything still calling it.
create or replace function public.club_settle_referrals(p_user_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform public.club_settle(p_user_id);
end;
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
  v_member jsonb;
  v_drops jsonb;
  v_preferences jsonb;
  v_founding_until timestamptz;
begin
  select profile.created_at
  into v_profile_created_at
  from public.profiles as profile
  where profile.id = p_user_id;
  if not found then
    raise exception 'club:no_profile' using errcode = 'P0001';
  end if;

  perform public.club_settle(p_user_id);
  perform public.club_ensure_member(p_user_id);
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

  select jsonb_build_object(
    'number', member.member_number,
    'since', member.member_since,
    'founding', member.founding
  )
  into v_member
  from public.club_members as member
  where member.user_id = p_user_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', club_drop.id,
        'starts_at', club_drop.starts_at,
        'ends_at', club_drop.ends_at,
        'claimed_at', claim.claimed_at
      )
      order by club_drop.starts_at
    ),
    '[]'::jsonb
  )
  into v_drops
  from public.club_drops as club_drop
  left join public.club_drop_claims as claim
    on claim.drop_id = club_drop.id and claim.user_id = p_user_id;

  select jsonb_build_object(
    'friends', preference.friend_notifications,
    'drops', preference.drop_notifications
  )
  into v_preferences
  from public.club_preferences as preference
  where preference.user_id = p_user_id;

  select config.founding_until into v_founding_until from public.club_config as config where config.id;

  return jsonb_build_object(
    'code', v_code,
    'qualified_invites', v_qualified,
    'pending_invites', v_pending,
    'invites', v_invites,
    'joined_via_invite', v_joined,
    'can_redeem', v_redeem_until is not null and now() < v_redeem_until,
    'redeem_until', v_redeem_until,
    'member', v_member,
    'drops', v_drops,
    'notifications', coalesce(v_preferences, jsonb_build_object('friends', true, 'drops', false)),
    'founding_open', v_founding_until is null or now() < v_founding_until,
    'founding_until', v_founding_until,
    'server_time', now()
  );
end;
$$;

-- Same as before, plus a notification for the friend whose code it was.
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

  insert into public.club_notifications (user_id, kind)
  values (v_referrer_id, 'invite_redeemed');

  return public.club_referral_json(v_referral);
end;
$$;

-- Keeps this month's icon for a member. Only while the drop is on.
create or replace function public.club_claim_drop(p_user_id uuid, p_drop_id text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform public.club_settle(p_user_id);
  perform public.club_ensure_member(p_user_id);
  if not exists (select 1 from public.club_members as member where member.user_id = p_user_id) then
    raise exception 'club:not_member' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.club_drops as club_drop
    where club_drop.id = p_drop_id and now() >= club_drop.starts_at and now() < club_drop.ends_at
  ) then
    raise exception 'club:drop_closed' using errcode = 'P0001';
  end if;

  insert into public.club_drop_claims (user_id, drop_id)
  values (p_user_id, p_drop_id)
  on conflict do nothing;
end;
$$;

-- Null leaves a setting as it is.
create or replace function public.club_set_preferences(
  p_user_id uuid,
  p_friend_notifications boolean,
  p_drop_notifications boolean
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  insert into public.club_preferences (user_id, friend_notifications, drop_notifications)
  values (p_user_id, coalesce(p_friend_notifications, true), coalesce(p_drop_notifications, false))
  on conflict (user_id) do update
  set
    friend_notifications = coalesce(p_friend_notifications, public.club_preferences.friend_notifications),
    drop_notifications = coalesce(p_drop_notifications, public.club_preferences.drop_notifications),
    updated_at = now();
end;
$$;

-- Queues "this month's icon is out" for members who asked for it, during a
-- drop's first three days, once per drop.
create or replace function public.club_enqueue_drop_notifications()
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  insert into public.club_notifications (user_id, kind, drop_id)
  select member.user_id, 'drop', club_drop.id
  from public.club_drops as club_drop
  join public.club_members as member on true
  join public.club_preferences as preference
    on preference.user_id = member.user_id and preference.drop_notifications
  where now() >= club_drop.starts_at
    and now() < least(club_drop.ends_at, club_drop.starts_at + interval '3 days')
    and not exists (
      select 1 from public.club_drop_claims as claim
      where claim.user_id = member.user_id and claim.drop_id = club_drop.id
    )
  on conflict do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Hands the sender up to p_limit unsent notifications and counts the
-- attempt. Ones that failed five times or are older than three days are
-- dropped. Rows locked by a parallel run are skipped.
create or replace function public.club_take_notifications(p_limit integer)
returns setof public.club_notifications
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.club_notifications as notification
  set sent_at = now(), last_error = coalesce(notification.last_error, 'expired')
  where notification.sent_at is null
    and (notification.attempts >= 5 or notification.created_at < now() - interval '3 days');

  return query
  with taken as (
    select notification.id
    from public.club_notifications as notification
    where notification.sent_at is null
    order by notification.created_at
    limit greatest(least(p_limit, 500), 1)
    for update skip locked
  )
  update public.club_notifications as notification
  set attempts = notification.attempts + 1
  from taken
  where notification.id = taken.id
  returning notification.*;
end;
$$;

-- Members who were already in before this migration, in the order they got in.
do $$
declare
  v_user uuid;
begin
  for v_user in
    select side.user_id
    from public.club_referrals as referral
    cross join lateral unnest(array[referral.referrer_id, referral.referee_id]) as side(user_id)
    where referral.status = 'qualified' and side.user_id is not null
    group by side.user_id
    order by min(referral.qualified_at)
  loop
    perform public.club_ensure_member(v_user);
  end loop;
end
$$;

revoke execute on function public.club_level(uuid) from public, anon, authenticated;
revoke execute on function public.club_ensure_member(uuid) from public, anon, authenticated;
revoke execute on function public.club_settle(uuid) from public, anon, authenticated;
revoke execute on function public.club_claim_drop(uuid, text) from public, anon, authenticated;
revoke execute on function public.club_set_preferences(uuid, boolean, boolean) from public, anon, authenticated;
revoke execute on function public.club_enqueue_drop_notifications() from public, anon, authenticated;
revoke execute on function public.club_take_notifications(integer) from public, anon, authenticated;

grant execute on function public.club_level(uuid) to service_role;
grant execute on function public.club_ensure_member(uuid) to service_role;
grant execute on function public.club_settle(uuid) to service_role;
grant execute on function public.club_claim_drop(uuid, text) to service_role;
grant execute on function public.club_set_preferences(uuid, boolean, boolean) to service_role;
grant execute on function public.club_enqueue_drop_notifications() to service_role;
grant execute on function public.club_take_notifications(integer) to service_role;
grant select on public.club_config to service_role;
grant select, insert, update on public.club_members to service_role;
grant usage on sequence public.club_member_number_seq to service_role;
grant select on public.club_drops to service_role;
grant select, insert on public.club_drop_claims to service_role;
grant select, insert, update on public.club_preferences to service_role;
grant select, insert, update on public.club_notifications to service_role;

-- Settles referrals, queues monthly-icon notifications and sends whatever is
-- waiting, every hour. The function itself holds sending back at night.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'gradey-club-notifications') then
    perform cron.unschedule('gradey-club-notifications');
  end if;
end
$$;

select cron.schedule(
  'gradey-club-notifications',
  '7 * * * *',
  $command$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'gradey_project_url')
      || '/functions/v1/club-notifications',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'gradey_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $command$
);
