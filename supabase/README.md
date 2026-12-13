# Gradey 2.0 Supabase Backend

This folder contains the Gradey ID platform backend:

For the current notification rollout, deployed versions, tests, and outstanding
device verification, see [29 September 2026 rollout](../Docs/PushNotifications-2026-09-29.md).

- Auth uses Supabase Auth with Sign in with Apple.
- Linked provider sessions are stored as encrypted payloads through `store_provider_secret`; school and canteen passwords are intentionally not accepted by the app payloads.
- `poll-new-marks` baselines marks on first link, then inserts new mark events only for unseen fingerprints.
- `send-apns` atomically claims due events, enforces global and per-school switches, defers quiet-hours events, summarizes one complete quiet-window group, applies lock-screen privacy, and tracks acceptance, retry, or suppression independently for every target device.
- Authenticated settings functions return canonical account state, update preferences, reconnect an owned school account in place, export user-owned data, and delete the Gradey ID account.

The password-removal changes in this checkout require a coordinated rollout. Link and relink require `x-gradey-provider-session: tokens-only-v1` before parsing a request body; they also reject password fields and require a separately established Bakaláři polling session. Polling uses refresh tokens only and requires reconnect when a token fails. Activation omits the poller's refresh token. The new database migration sanitizes every encrypted write and read, including legacy payloads, while preserving APNs device tokens stored in the same table.

Existing ciphertext needs a separate cleanup; applying the migration alone does not erase it. See [rollout and policy text](../Docs/BakalariPasswordPrivacy.md) and `Scripts/purge-provider-passwords.ts` (dry-run by default). Do not claim the live service is password-free until deployment and cleanup have been verified.

## Remote project

- Project ref: `<your-project-ref>`
- Project URL: `https://<your-project-ref>.supabase.co`
- Region: `eu-central-1`
- App redirect URL: `gradey://auth`

As of 2026-07-19, the remote project is active, migrations through `20260718225228` have been applied, all Edge Functions are deployed, Apple auth is enabled, email signups are disabled, APNs secrets are configured, `gradey-poll-new-marks` runs every five minutes, and `gradey-send-apns` runs every minute through `pg_cron` + `pg_net`.

Required project secrets:

```sh
supabase secrets set PROVIDER_SECRET_KEY="at-least-32-random-characters"
supabase secrets set CRON_SECRET="random-cron-secret"
supabase secrets set APNS_TEAM_ID="..."
supabase secrets set APNS_KEY_ID="..."
supabase secrets set APNS_TOPIC="com.bukovinafilip.BakalariMarks"
supabase secrets set APNS_PRIVATE_KEY_P8="$(cat AuthKey_XXXXXXXXXX.p8)"
```

Schedule polling with Supabase scheduled functions:

```sh
supabase functions deploy poll-new-marks --no-verify-jwt
supabase functions deploy send-apns --no-verify-jwt
```

`register-device` also runs without the gateway JWT check: `DELETE` (sign-out) removes a registration by the device token alone, so an offline sign-out can finish on the next launch. `POST` still requires a Gradey ID session inside the function.

```sh
supabase functions deploy register-device --no-verify-jwt
```

Run `poll-new-marks` every few minutes and pass `x-cron-secret: $CRON_SECRET`; the function chooses the next per-account poll time using the 15-minute daytime / hourly overnight rule.

The polling schedule is managed by `migrations/202607010001_gradey_scheduled_polling.sql`. The settings/notification migration also calls `/functions/v1/send-apns` every minute so deferred and retryable events are recovered. Both schedules reuse the project URL and cron secret stored in Supabase Vault.

The nested `poll-new-marks` → `send-apns` request is latency-only and best effort; the one-minute Cron dispatcher is the correctness and recovery path, including when the platform rate-limits nested Edge Function calls.

Before deploying the client, apply migrations and deploy the backward-compatible functions. The notification migration suppresses pre-migration undelivered events so an old-notification burst cannot occur. Verify `cron.job_run_details` for both `gradey-poll-new-marks` and `gradey-send-apns`, and inspect dispatcher logs for claimed, sent, rescheduled, suppressed, retried, and invalidated-token counts.

APNs delivery is intentionally at-least-once. Each event/device target persists its `apns-id`; quiet summaries derive a stable request and collapse identity from the persisted quiet-window key and device ID. If a worker stops after APNs accepts a request but before the database commit, the retry therefore reuses the same identity so APNs can collapse the duplicate. A successful target is terminal and is never retried merely because a different device failed.

## Apple auth maintenance

Apple auth settings live in `config.toml` and are pushed with the Supabase CLI. The Apple client secret is a signed JWT generated from the Apple `.p8` key and expires after about six months, so rotate it before expiry and run `supabase config push --project-ref <your-project-ref> --yes` with `APPLE_CLIENT_SECRET` set in the shell environment.

Do not commit Apple private keys, client secret JWTs, Supabase service role keys, or cron secrets.

## Passkeys

Do not enable passkeys until Gradey has a stable HTTPS domain and Associated Domains entry for the passkey Relying Party ID. Changing the Relying Party ID later would strand already-created passkeys.
