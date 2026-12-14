-- The client computes the same ladder from club_status. Only qualified
-- outgoing referrals count toward ranks. Joining through a friend grants
-- membership but never adds an outgoing referral.
create or replace function public.club_level(p_user_id uuid)
returns integer
language sql
stable
security invoker
set search_path = ''
as $$
  select case
    when invited >= 50 then 7
    when invited >= 20 then 6
    when invited >= 12 then 5
    when invited >= 8 then 4
    when invited >= 5 then 3
    when invited >= 3 then 2
    when invited >= 1 or joined then 1
    else 0
  end
  from (
    select count(*) filter (where referrer_id = p_user_id) as invited,
           bool_or(referee_id = p_user_id) as joined
    from public.club_referrals
    where status = 'qualified'
      and (referrer_id = p_user_id or referee_id = p_user_id)
  ) as activity;
$$;

revoke execute on function public.club_level(uuid) from public, anon, authenticated;
grant execute on function public.club_level(uuid) to service_role;

-- Per-install localization capability only. Never used to grant rewards.
-- Existing Club builds only include notification copy for levels 1–3.
alter table public.device_push_tokens
  add column if not exists club_level_count smallint not null default 3;
