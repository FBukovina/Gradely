-- Already applied in production; recorded here so the repo matches the remote
-- migration history and `supabase db push` works again.
alter table public.device_push_tokens
  drop constraint device_push_tokens_platform_check,
  add constraint device_push_tokens_platform_check
    check (platform in ('ios', 'macos', 'android'));
