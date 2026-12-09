-- Gradey for Web: confirmation code for QR pairing.
-- After approving, the app shows a short code that has to be typed into the
-- browser before the session is handed over. A browser the approver cannot see
-- (a QR code or gradey://pair link sent by someone else) never learns the code.

alter table public.web_pairing_challenges
  add column if not exists confirm_code_hash text,
  add column if not exists confirm_failed_attempts integer not null default 0;

notify pgrst, 'reload schema';
