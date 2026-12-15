-- Short-lived, synthetic review grants. No student, account or provider identifiers.
create table public.gradey_mcp_review_grants (
  grant_hash text primary key check (grant_hash ~ '^[0-9a-f]{64}$'),
  refresh_hash text not null check (refresh_hash ~ '^[0-9a-f]{64}$'),
  revoked boolean not null default false,
  expires_at timestamptz not null default now() + interval '30 days'
);
alter table public.gradey_mcp_review_grants enable row level security;
revoke all on public.gradey_mcp_review_grants from public, anon, authenticated;
grant select, insert, update, delete on public.gradey_mcp_review_grants to service_role;
