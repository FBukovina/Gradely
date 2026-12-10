-- Gradey for Web: passkey sign-in for a browser that was linked by QR before.
--
-- A passkey belongs to one linked browser (one web_sessions row), because the
-- Bakaláři token family behind it can only be used from one place: refresh
-- tokens are single-use. Signing in with the passkey wakes that same row up
-- with new session tokens.
--
-- A session with a live passkey (passkey_until in the future) is not revoked
-- when it expires or the browser signs out. Its session token is replaced and
-- expires_at is set to the moment it went to sleep, but the school tokens stay
-- until the passkey wakes it or the passkey runs out. Revoking the session,
-- from the app or anywhere else, deletes its passkeys with it.

alter table public.web_sessions
  add column if not exists passkey_until timestamptz;

create table if not exists public.web_passkeys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  web_session_id uuid not null references public.web_sessions(id) on delete cascade,
  credential_id text not null unique,
  public_key text not null,
  sign_count bigint not null default 0,
  transports text[] not null default '{}',
  webauthn_user_id text not null,
  device_type text,
  backed_up boolean not null default false,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create index if not exists web_passkeys_session_idx
  on public.web_passkeys(web_session_id);

create table if not exists public.web_passkey_challenges (
  id uuid primary key default gen_random_uuid(),
  challenge text not null,
  purpose text not null check (purpose in ('register', 'login')),
  web_session_id uuid references public.web_sessions(id) on delete cascade,
  webauthn_user_id text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

create index if not exists web_passkey_challenges_expires_idx
  on public.web_passkey_challenges(expires_at);

alter table public.web_passkeys enable row level security;
alter table public.web_passkey_challenges enable row level security;

-- Public keys and challenges are reached only through the web BFF gateway.
revoke all on table public.web_passkeys, public.web_passkey_challenges
  from public, anon, authenticated, service_role;

grant select, insert, update, delete on table
  public.web_passkeys,
  public.web_passkey_challenges
to service_role;

-- A revoked browser keeps no way back in: its passkeys go with it.
create or replace function public.drop_passkeys_of_revoked_web_session()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.revoked_at is not null and old.revoked_at is null then
    new.passkey_until := null;
    delete from public.web_passkeys as passkey
    where passkey.web_session_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists on_web_session_revoked_drop_passkeys on public.web_sessions;
create trigger on_web_session_revoked_drop_passkeys
before update of revoked_at on public.web_sessions
for each row execute function public.drop_passkeys_of_revoked_web_session();

revoke execute on function public.drop_passkeys_of_revoked_web_session()
  from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
