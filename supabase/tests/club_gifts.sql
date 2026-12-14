begin;
select '1..1';
do $$
declare
  giver uuid := gen_random_uuid();
  friend uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  same_school_id uuid := gen_random_uuid();
  linked_before uuid := gen_random_uuid();
  no_school uuid := gen_random_uuid();
  gift text;
  snapshot jsonb;
begin
  insert into auth.users(id, email, raw_user_meta_data)
  select id, id || '@example.invalid', '{}' from unnest(array[giver, friend, other, same_school_id, linked_before, no_school]) id;
  update public.profiles set created_at = now() - interval '100 days' where id = friend;
  insert into public.linked_accounts(user_id, provider, base_url, provider_user_id, display_name, school_identity_key)
  select id, 'bakalari', 'https://example.invalid', identity_id, 'Club test', identity_id
  from (values (giver, giver::text), (same_school_id, giver::text), (friend, friend::text),
               (linked_before, linked_before::text), (other, other::text)) as fixture(id, identity_id);

  assert not has_function_privilege('authenticated', 'public.club_issue_gift(uuid)', 'execute');
  assert not has_function_privilege('anon', 'public.club_claim_gift(uuid,text)', 'execute');
  assert not has_table_privilege('authenticated', 'public.club_gifts', 'select');
  assert not has_table_privilege('anon', 'public.club_gifts', 'insert');
  assert (select relrowsecurity from pg_class where oid = 'public.club_gifts'::regclass);
  execute 'set local role service_role';
  insert into public.club_referrals(referrer_id, school_identity_key, status, qualified_at)
  select giver, gen_random_uuid()::text, 'qualified', now() from generate_series(1,49);
  begin
    perform public.club_issue_gift(giver);
    assert false, '49 is too few';
  exception when raise_exception then assert sqlerrm = 'club:gift_locked'; end;

  insert into public.club_referrals(referrer_id, school_identity_key, status, qualified_at)
  select giver, school_identity_key, 'qualified', now() from public.linked_accounts where user_id = linked_before;
  gift := public.club_issue_gift(giver);
  assert gift ~ '^G50-[0-9A-F]{32}$' and gift = public.club_issue_gift(giver);
  begin
    perform public.club_claim_gift(giver, gift);
    assert false;
  exception when raise_exception then assert sqlerrm = 'club:own_code'; end;
  begin
    perform public.club_claim_gift(same_school_id, gift);
    assert false;
  exception when raise_exception then assert sqlerrm = 'club:own_code'; end;
  begin
    perform public.club_claim_gift(linked_before, gift);
    assert false;
  exception when raise_exception then assert sqlerrm = 'club:school_already_used'; end;
  begin
    perform public.club_claim_gift(no_school, gift);
    assert false;
  exception when raise_exception then assert sqlerrm = 'club:school_not_linked'; end;

  insert into public.club_referrals(referrer_id, referee_id, school_identity_key, status)
  values (giver, other, gen_random_uuid()::text, 'pending');
  begin
    perform public.club_claim_gift(other, gift);
    assert false;
  exception when raise_exception then assert sqlerrm = 'club:already_joined'; end;

  perform public.club_claim_gift(friend, lower(gift));
  snapshot := public.club_status(friend);
  assert snapshot #>> '{joined_via_invite,status}' = 'qualified';
  assert (snapshot #>> '{member,number}')::int > 0;
  assert (snapshot ->> 'qualified_invites')::int = 0 and public.club_level(friend) = 1;
  assert (public.club_status(giver) ->> 'qualified_invites')::int = 50;
  assert (select code is null and redeemed_at is not null from public.club_gifts where giver_id = giver);
  begin
    perform public.club_claim_gift(other, gift);
    assert false;
  exception when raise_exception then assert sqlerrm = 'club:invalid_gift'; end;
  begin
    perform public.club_issue_gift(giver);
    assert false;
  exception when raise_exception then assert sqlerrm = 'club:gift_used'; end;
end
$$;
select 'ok 1 - FIFTY gives exactly one immediate membership without outbound credit';
rollback;
