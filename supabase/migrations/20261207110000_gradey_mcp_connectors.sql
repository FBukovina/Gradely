alter table public.web_sessions
  add column kind text not null default 'browser' check (kind in ('browser', 'ai_connector', 'demo')),
  add column client_name text,
  alter column user_id drop not null,
  add constraint web_sessions_kind_owner check (
    (kind = 'demo' and user_id is null and linked_account_id is null and secret_id is null)
    or (kind <> 'demo' and user_id is not null)
  );

alter table public.web_pairing_challenges
  add column kind text not null default 'browser' check (kind in ('browser', 'ai_connector')),
  add column client_name text;

create table public.web_oauth_clients (
  id text primary key,
  redirect_uris text[] not null,
  created_at timestamptz not null default now()
);

create table public.web_oauth_requests (
  id uuid primary key references public.web_pairing_challenges(id) on delete cascade,
  client_id text not null,
  client_name text not null,
  redirect_uri text not null,
  state text,
  pkce text not null,
  scope text,
  resource text not null,
  code_hash text unique,
  session_id uuid references public.web_sessions(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz
);

create table public.web_oauth_tokens (
  hash text primary key,
  session_id uuid not null references public.web_sessions(id) on delete cascade,
  client_id text not null,
  resource text not null,
  scope text,
  expires_at timestamptz not null,
  kind text not null check (kind in ('access', 'refresh')),
  used_at timestamptz
);

create index web_oauth_tokens_session_idx on public.web_oauth_tokens(session_id);

alter table public.web_oauth_clients enable row level security;
alter table public.web_oauth_requests enable row level security;
alter table public.web_oauth_tokens enable row level security;
revoke all on public.web_oauth_clients, public.web_oauth_requests, public.web_oauth_tokens from public, anon, authenticated;
grant select, insert, update, delete on public.web_oauth_clients, public.web_oauth_requests, public.web_oauth_tokens to service_role;

create or replace function public.cleanup_deleted_web_session_secret()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.revoked_at is null or old.revoked_at is not null then
      return new;
    end if;
    delete from public.web_oauth_tokens where session_id = old.id;
    delete from public.web_oauth_requests where session_id = old.id;
  end if;

  if old.secret_id is not null then
    delete from public.encrypted_provider_secrets as secret
    where secret.id = old.secret_id and secret.user_id = old.user_id
      and not exists (select 1 from public.web_sessions where secret_id = secret.id)
      and not exists (select 1 from public.linked_accounts where secret_id = secret.id)
      and not exists (select 1 from public.device_push_tokens where token_secret_id = secret.id);
  end if;
  return old;
end;
$$;

create trigger on_web_session_revoked
after update of revoked_at on public.web_sessions
for each row when (new.revoked_at is not null and old.revoked_at is null)
execute function public.cleanup_deleted_web_session_secret();

create or replace function public.revoke_web_session(
  p_user_id uuid, p_session_id uuid, p_reason text default 'user_revoked'
)
returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare
  v_session public.web_sessions%rowtype;
  v_reason text := coalesce(nullif(p_reason, ''), 'user_revoked');
begin
  select * into v_session from public.web_sessions
  where id = p_session_id and user_id is not distinct from p_user_id
  for update;
  if not found then return false; end if;
  if v_session.revoked_at is not null then return true; end if;
  update public.web_sessions
  set revoked_at = now(), revoke_reason = v_reason, secret_id = null,
      previous_session_token_hash = null, previous_token_grace_until = null
  where id = p_session_id;
  if p_user_id is not null then
    insert into public.account_audit_logs (user_id, linked_account_id, event_name, metadata)
    values (p_user_id, v_session.linked_account_id, 'web_session_revoked',
      jsonb_build_object('web_session_id', p_session_id, 'browser_name', v_session.browser_name,
        'os_name', v_session.os_name, 'kind', v_session.kind, 'reason', v_reason));
  end if;
  return true;
end;
$$;

create or replace function public.revoke_all_web_sessions(
  p_user_id uuid, p_reason text default 'user_revoked_all'
)
returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  v_count integer;
  v_reason text := coalesce(nullif(p_reason, ''), 'user_revoked_all');
begin
  update public.web_sessions
  set revoked_at = now(), revoke_reason = v_reason, secret_id = null,
      previous_session_token_hash = null, previous_token_grace_until = null
  where user_id = p_user_id and revoked_at is null;
  get diagnostics v_count = row_count;
  if v_count > 0 then
    insert into public.account_audit_logs (user_id, event_name, metadata)
    values (p_user_id, 'web_sessions_revoked_all',
      jsonb_build_object('revoked_count', v_count, 'reason', v_reason));
  end if;
  return v_count;
end;
$$;

create function public.web_oauth_complete(
  p_request_id uuid, p_binding_hash text, p_code_hash text, p_demo boolean
)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_request public.web_oauth_requests%rowtype;
  v_pair public.web_pairing_challenges%rowtype;
  v_session_id uuid;
begin
  select * into v_pair from public.web_pairing_challenges
  where id = p_request_id and browser_binding_hash = p_binding_hash and kind = 'ai_connector'
  for update;
  if not found then return null; end if;
  select * into v_request from public.web_oauth_requests
  where id = p_request_id and code_hash is null and expires_at > now();
  if not found then return null; end if;

  if p_demo and v_pair.status = 'pending' then
    insert into public.web_sessions
      (kind, client_name, provider, base_url, student_name, school_name, session_token_hash,
       csrf_token_hash, browser_name, os_name, device_label, user_agent_family, expires_at)
    values ('demo', v_request.client_name, 'bakalari', 'https://demo.invalid/', 'Alex Demo',
      'Gradey Demo School', gen_random_uuid()::text, gen_random_uuid()::text,
      v_request.client_name, 'AI', v_request.client_name, 'oauth:ai', now() + interval '1 day')
    returning id into v_session_id;
  elsif not p_demo and v_pair.status = 'approved' then
    select id into v_session_id from public.web_sessions
    where id = v_pair.web_session_id and kind = 'ai_connector' and revoked_at is null
      and expires_at > now() and secret_id is not null for update;
    if not found then return null; end if;
  else
    return null;
  end if;

  update public.web_pairing_challenges set status = 'claimed', claimed_at = now(), web_session_id = v_session_id
  where id = p_request_id;
  update public.web_oauth_requests set code_hash = p_code_hash, session_id = v_session_id,
    expires_at = now() + interval '2 minutes' where id = p_request_id;
  return jsonb_build_object('redirectUri', v_request.redirect_uri, 'state', v_request.state);
end;
$$;

create function public.web_oauth_exchange(
  p_grant text, p_client_id text, p_resource text, p_hash text, p_redirect_uri text,
  p_pkce text, p_access_hash text, p_refresh_hash text
)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_request public.web_oauth_requests%rowtype;
  v_token public.web_oauth_tokens%rowtype;
  v_session public.web_sessions%rowtype;
  v_session_id uuid;
  v_scope text;
begin
  if p_grant = 'authorization_code' then
    select session_id into v_session_id from public.web_oauth_requests
    where code_hash = p_hash;
  elsif p_grant = 'refresh_token' then
    select session_id into v_session_id from public.web_oauth_tokens
    where hash = p_hash and kind = 'refresh';
  end if;

  select * into v_session from public.web_sessions
  where id = v_session_id and kind in ('ai_connector', 'demo') and revoked_at is null
    and expires_at > now() and (kind = 'demo' or secret_id is not null)
  for update;
  if not found then return null; end if;

  if p_grant = 'authorization_code' then
    update public.web_oauth_requests set used_at = now()
    where code_hash = p_hash and client_id = p_client_id and resource = p_resource
      and redirect_uri = p_redirect_uri and pkce = p_pkce and used_at is null and expires_at > now()
    returning * into v_request;
    if not found then return null; end if;
    v_scope := v_request.scope;
  else
    select * into v_token from public.web_oauth_tokens
    where hash = p_hash and client_id = p_client_id and resource = p_resource and kind = 'refresh';
    if not found then return null; end if;
    if v_token.used_at is not null then
      perform public.revoke_web_session(v_session.user_id, v_session.id, 'oauth_refresh_reuse');
      return null;
    end if;
    if v_token.expires_at <= now() then return null; end if;
    update public.web_oauth_tokens set used_at = now() where hash = p_hash;
    v_scope := v_token.scope;
  end if;

  delete from public.web_oauth_tokens where session_id = v_session_id and kind = 'access';
  insert into public.web_oauth_tokens (hash, session_id, client_id, resource, scope, expires_at, kind)
  values (p_access_hash, v_session_id, p_client_id, p_resource, v_scope, now() + interval '10 minutes', 'access'),
         (p_refresh_hash, v_session_id, p_client_id, p_resource, v_scope, v_session.expires_at, 'refresh');
  update public.web_sessions set last_active_at = now() where id = v_session_id;
  return jsonb_build_object('scope', v_scope);
end;
$$;

revoke execute on function public.web_oauth_complete(uuid, text, text, boolean) from public, anon, authenticated;
revoke execute on function public.web_oauth_exchange(text, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.web_oauth_complete(uuid, text, text, boolean) to service_role;
grant execute on function public.web_oauth_exchange(text, text, text, text, text, text, text, text) to service_role;

select cron.schedule('gradey-oauth-cleanup', '*/15 * * * *', $job$
  delete from public.web_pairing_challenges
    where kind = 'ai_connector' and expires_at < now() - interval '5 minutes';
  delete from public.web_sessions
    where kind in ('ai_connector', 'demo') and (expires_at <= now() or revoked_at is not null);
$job$);

notify pgrst, 'reload schema';
