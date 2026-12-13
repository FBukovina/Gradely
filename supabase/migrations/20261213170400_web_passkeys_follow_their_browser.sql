-- A passkey added from a Gradey for Web session goes when that browser is
-- revoked (one by one, or with revoke-all). Such a passkey proves only the
-- browser session it was made in, which a QR link can hand to someone else, so
-- it must not outlive it. Passkeys made in the app stay.

create or replace function public.drop_web_passkeys_of_revoked_web_session()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.gradey_passkeys as passkey
  where passkey.web_session_id = new.id
    and passkey.created_from = 'web';

  -- No passkey left: nothing can wake the person's other browsers.
  if not exists (select 1 from public.gradey_passkeys where user_id = new.user_id) then
    update public.web_sessions
    set passkey_until = null
    where user_id = new.user_id
      and revoked_at is null
      and passkey_until is not null;
  end if;
  return null;
end;
$$;

-- After the row is updated, so revoke-all can clear its other browsers too.
drop trigger if exists on_web_session_revoked_drop_web_passkeys on public.web_sessions;
create trigger on_web_session_revoked_drop_web_passkeys
after update of revoked_at on public.web_sessions
for each row
when (old.revoked_at is null and new.revoked_at is not null)
execute function public.drop_web_passkeys_of_revoked_web_session();

revoke execute on function public.drop_web_passkeys_of_revoked_web_session()
  from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
