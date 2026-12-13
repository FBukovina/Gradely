-- link-school-account counted a user's school accounts and then called
-- upsert_school_link separately, so concurrent requests could all pass the
-- check and link far more than 8 accounts to the shared poller. The limit now
-- lives here, behind a per-user transaction lock, so it holds atomically.
-- Every linked account is polled on the shared schedule. Nobody has this many
-- children or schools; a long list is someone loading the poller.

create or replace function public.upsert_school_link(
  p_user_id uuid,
  p_provider public.linked_account_provider,
  p_provider_user_id text,
  p_base_url text,
  p_display_name text,
  p_school_name text,
  p_payload jsonb,
  p_key text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_identity_key text;
  v_existing public.linked_accounts%rowtype;
  v_result public.linked_accounts%rowtype;
  v_secret_id uuid;
  v_old_secret_id uuid;
  v_had_existing boolean := false;
begin
  if p_provider not in ('bakalari'::public.linked_account_provider, 'eduPage'::public.linked_account_provider) then
    raise exception 'unsupported school provider' using errcode = '22023';
  end if;

  if p_key is null or length(p_key) < 32 then
    raise exception 'PROVIDER_SECRET_KEY must be set and at least 32 characters';
  end if;

  v_identity_key := public.school_account_identity_key(
    p_provider,
    p_base_url,
    p_provider_user_id
  );
  if v_identity_key is null then
    raise exception 'school identity is incomplete' using errcode = '22023';
  end if;

  -- Serializes links per user so the limit below can't be raced.
  perform pg_advisory_xact_lock(
    hashtextextended('upsert_school_link:' || p_user_id::text, 0)
  );

  select account.*
  into v_existing
  from public.linked_accounts as account
  where account.user_id = p_user_id
    and account.provider = p_provider
    and account.school_identity_key = v_identity_key
  for update;
  v_had_existing := found;

  if not v_had_existing and (
    select count(*)
    from public.linked_accounts as account
    where account.user_id = p_user_id
      and account.provider in ('bakalari'::public.linked_account_provider, 'eduPage'::public.linked_account_provider)
  ) >= 8 then
    raise exception 'school_link:too_many_accounts' using errcode = 'P0001';
  end if;

  insert into public.encrypted_provider_secrets (user_id, ciphertext)
  values (
    p_user_id,
    extensions.pgp_sym_encrypt(
      public.sanitize_provider_secret(p_payload)::text,
      p_key,
      'compress-algo=1,cipher-algo=aes256'
    )
  )
  returning id into v_secret_id;

  if v_had_existing then
    v_old_secret_id := v_existing.secret_id;
    update public.linked_accounts as account
    set
      provider_user_id = p_provider_user_id,
      base_url = p_base_url,
      display_name = coalesce(nullif(p_display_name, ''), p_provider::text),
      school_name = p_school_name,
      status = 'active',
      secret_id = v_secret_id,
      failure_count = 0,
      action_required_reason = null,
      last_synced_at = now(),
      next_poll_at = now() + interval '15 minutes',
      updated_at = now()
    where account.id = v_existing.id
    returning account.* into v_result;
  else
    begin
      insert into public.linked_accounts (
        user_id,
        provider,
        provider_user_id,
        base_url,
        display_name,
        school_name,
        status,
        notifications_enabled,
        secret_id,
        last_synced_at,
        next_poll_at,
        school_identity_key
      ) values (
        p_user_id,
        p_provider,
        p_provider_user_id,
        p_base_url,
        coalesce(nullif(p_display_name, ''), p_provider::text),
        p_school_name,
        'active',
        true,
        v_secret_id,
        now(),
        now() + interval '15 minutes',
        v_identity_key
      )
      returning * into v_result;
    exception when unique_violation then
      select account.*
      into strict v_existing
      from public.linked_accounts as account
      where account.user_id = p_user_id
        and account.provider = p_provider
        and account.school_identity_key = v_identity_key
      for update;

      v_old_secret_id := v_existing.secret_id;
      update public.linked_accounts as account
      set
        provider_user_id = p_provider_user_id,
        base_url = p_base_url,
        display_name = coalesce(nullif(p_display_name, ''), p_provider::text),
        school_name = p_school_name,
        status = 'active',
        secret_id = v_secret_id,
        failure_count = 0,
        action_required_reason = null,
        last_synced_at = now(),
        next_poll_at = now() + interval '15 minutes',
        updated_at = now()
      where account.id = v_existing.id
      returning account.* into v_result;
    end;
  end if;

  if v_old_secret_id is not null and v_old_secret_id <> v_secret_id then
    delete from public.encrypted_provider_secrets as secret
    where secret.id = v_old_secret_id
      and secret.user_id = p_user_id
      and not exists (
        select 1
        from public.linked_accounts as account
        where account.secret_id = secret.id
      )
      and not exists (
        select 1
        from public.device_push_tokens as device
        where device.token_secret_id = secret.id
      );
  end if;

  return to_jsonb(v_result);
end;
$$;

revoke execute on function public.upsert_school_link(
  uuid,
  public.linked_account_provider,
  text,
  text,
  text,
  text,
  jsonb,
  text
) from public, anon, authenticated;
grant execute on function public.upsert_school_link(
  uuid,
  public.linked_account_provider,
  text,
  text,
  text,
  text,
  jsonb,
  text
) to service_role;
