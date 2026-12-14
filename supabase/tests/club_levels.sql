begin;
select '1..1';
do $$
declare
  inviter uuid := gen_random_uuid();
  joiner uuid := gen_random_uuid();
  expected integer[] := array[1, 1, 2, 2, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 5, 5, 5, 5] || array_fill(6, array[30]) || array[7, 7];
  member_no bigint;
begin
  insert into auth.users(id, email, raw_user_meta_data)
  values (inviter, inviter || '@example.invalid', '{}'),
         (joiner, joiner || '@example.invalid', '{}');

  assert not has_function_privilege('authenticated', 'public.club_level(uuid)', 'execute');
  assert not has_function_privilege('anon', 'public.club_level(uuid)', 'execute');
  execute 'set local role service_role';
  insert into public.club_referrals(referrer_id, school_identity_key, status)
  values (inviter, gen_random_uuid()::text, 'pending'), (inviter, gen_random_uuid()::text, 'void');
  assert public.club_level(inviter) = 0, 'pending and void invites must not count';

  for i in 1..array_length(expected, 1) loop
    insert into public.club_referrals(referrer_id, referee_id, school_identity_key, status, qualified_at)
    values (inviter, case when i = 1 then joiner end, gen_random_uuid()::text, 'qualified', now());
    -- The pending and void rows above must not unlock FIFTY at 48 or 49.
    assert public.club_level(inviter) = expected[i], 'wrong rank at ' || i;
    assert public.club_level(joiner) = 1, 'a friend joining by invite earns membership';
    perform public.club_ensure_member(inviter);
    if i = 1 then
      select member_number into strict member_no from public.club_members where user_id = inviter;
    end if;
    assert (select member_number from public.club_members where user_id = inviter) = member_no;
  end loop;

  insert into public.club_referrals(referrer_id, school_identity_key, status)
  select joiner, gen_random_uuid()::text, 'qualified' from generate_series(1, 7);
  assert public.club_level(joiner) = 3, 'joining through a friend does not count as an outgoing invite';
end
$$;
select 'ok 1 - Club levels, stable membership and service-only access';
rollback;
