-- A TestFlight approval applies only to the specific OAuth session.
-- Push capabilities are per installation and are reset by older clients.
alter table public.web_sessions
  add column if not exists connector_testflight boolean not null default false;
alter table public.device_push_tokens
  add column if not exists supports_club boolean not null default false;
