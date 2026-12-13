-- Concurrent links serialize on the per-user lock in upsert_school_link, so
-- checking the limit sequentially covers what each racing request sees.
begin;
select '1..1';
do $$
declare
  v_user uuid := gen_random_uuid();
  v_key text := 'synthetic-test-encryption-key-at-least-32-characters';
  v_payload jsonb := '{"provider":"bakalari","baseURL":"https://school.example/","refreshToken":"refresh","pollingSessionEstablishedAt":"2026-12-13T12:00:00Z"}';
  v_first jsonb;
  v_relinked jsonb;
  v_index integer;
begin
  insert into auth.users(id, email, raw_user_meta_data)
  values (v_user, 'school-limit-fixture@example.invalid', '{}'::jsonb);

  execute 'set local role service_role';

  for v_index in 1..8 loop
    v_relinked := public.upsert_school_link(v_user, 'bakalari', 'student-' || v_index, 'https://school-' || v_index || '.example/', 'Student', null, v_payload, v_key);
    if v_index = 1 then
      v_first := v_relinked;
    end if;
  end loop;

  begin
    perform public.upsert_school_link(v_user, 'eduPage', 'student-9', 'https://school-9.edupage.org/', 'Student', null, v_payload, v_key);
    assert false, 'a ninth school account must be rejected';
  exception when sqlstate 'P0001' then
    assert sqlerrm = 'school_link:too_many_accounts', 'limit must raise the mapped error';
  end;

  v_relinked := public.upsert_school_link(v_user, 'bakalari', 'student-1', 'https://school-1.example/', 'Student', null, v_payload, v_key);
  assert v_relinked->>'id' = v_first->>'id', 'relinking an existing account at the limit must still work';
  assert (select count(*) from public.linked_accounts where user_id = v_user) = 8, 'the limit must hold';
end
$$;
select 'ok 1 - school account limit is enforced in upsert_school_link';
rollback;
