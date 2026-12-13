-- AI connector refresh tokens are single use (RFC 9700 4.14.2). The connector's
-- web session is the token family; it keeps the SHA-256 of the jti of the one
-- refresh token that may be traded next. The web-bff-gateway swaps it on every
-- refresh, and a code or refresh token that no longer matches revokes the
-- session. Null until the authorization code is traded, which also makes the
-- code single use across every server instance.

alter table public.web_sessions
  add column if not exists connector_refresh_jti_hash text;
