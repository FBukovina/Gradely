-- Passkey sign-in on a new device (function passkey-sign-in) runs without a
-- Gradey ID session, so its rate limit used to be one shared count for
-- everyone: one noisy client could lock everybody out. Login challenges now
-- carry a hash of the caller's IP, and each client gets its own limit on top
-- of a much higher shared ceiling. The hash is keyed (HMAC with a server
-- secret), holds no address, and goes with the challenge minutes later.

alter table public.school_passkey_challenges
  add column if not exists client_hash text
    check (client_hash is null or client_hash ~ '^[0-9a-f]{64}$');

create index if not exists school_passkey_challenges_client_recent
  on public.school_passkey_challenges (purpose, client_hash, created_at)
  where client_hash is not null;

notify pgrst, 'reload schema';
