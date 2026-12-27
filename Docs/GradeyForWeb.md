# Gradey for Web — Architecture, Security & Deployment

Gradey for Web extends the Gradey 2 ecosystem with a desktop-first web client (`web/`) authenticated exclusively via QR-based device linking from Gradey on iPhone (`Settings → Linked Devices → Link a Device`).

---

## 1. Architectural Overview & Bakaláři Token Isolation

### Why a Same-Origin Backend-for-Frontend (BFF) Is Required

1. **Bakaláři single-use rotating refresh tokens (`POST /api/login`)**:
   - Bakaláři OAuth2 (`client_id=ANDR`) rotates `refresh_token` on every redemption and immediately invalidates the previous refresh token (`400 Bad Request: token already redeemed`).
   - Sharing a refresh token between the iPhone, the Supabase background mark poller, or multiple web browsers would break sessions as soon as two clients refresh.
   - **Solution**: When the user approves a web browser on their iPhone (`GradeyLinkedWebDeviceClient.makeDedicatedWebSessionPayload`), the iPhone performs a **separate direct HTTPS sign-in to the school server** using its device-only Keychain credentials (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`). It verifies `newRefreshToken != phoneRefreshToken` and uploads **only** that dedicated web token family (`accessToken`, `refreshToken`, `expiresAt`, `webSessionEstablishedAt`).
   - Raw school passwords never leave the iPhone, never appear in QR codes, and are rejected at both the HTTP boundary (`containsProviderPassword`) and the database encryption allowlist (`sanitize_provider_secret`).
   - Once paired, the web session refreshes its own Bakaláři token family independently on the server using a per-session single-flight mutex (`SchoolProviderProxy.refreshLocks`), **so the phone does not need to stay online**.
   - **Architectural limitation**: If the school server eventually revokes or expires the web session's refresh token (for example, after a school password change or extended inactivity), the backend cannot re-authenticate with a password because passwords are never stored. The web client transitions cleanly back to the QR login screen with a prompt to link again.

2. **First-party `HttpOnly; Secure; SameSite=Lax` cookies & school CORS**:
   - Individual Czech schools self-host Bakaláři on IIS servers that do not emit CORS headers for third-party web origins and reject `Accept-Language: *` with HTTP 500.
   - Browser JavaScript never holds Bakaláři tokens, Supabase tokens, or credentials in `localStorage` or `sessionStorage`.
   - The Gradey for Web BFF serves both the static SPA (`dist/client`) and `/api/*` from the **same origin**, authenticating the browser exclusively with an opaque 256-bit `__Host-gradey_session` cookie (`HttpOnly; Secure; SameSite=Lax; Path=/`).

---

## 2. Cryptographic QR Pairing Flow

```mermaid
sequenceDiagram
    participant Browser as Gradey for Web (Browser)
    participant BFF as Gradey Web BFF + Store
    participant Phone as Gradey iOS (Authenticated)
    participant School as School Bakaláři HTTPS

    Browser->>BFF: POST /api/auth/qr/challenges (Same-Origin)
    BFF-->>Browser: Set-Cookie: __Host-gradey_qr=<256b browserSecret> (HttpOnly, Secure, SameSite=Lax)<br/>{ challengeId, qrPayload: "gradey://pair?v=1&c=<uuid>&t=<256b qrSecret>", ttlSeconds: 60 }
    Browser->>BFF: GET /api/auth/qr/challenges/:id/events (SSE + __Host-gradey_qr cookie)
    Phone->>BFF: POST /api/mobile/qr/inspect (Bearer Gradey ID JWT + { challengeId, qrSecret })
    BFF-->>Browser: SSE status: "scanned"
    BFF-->>Phone: { browserName, osName, deviceLabel, expiresAt }
    Note over Phone: User reviews Browser & OS confirmation sheet
    Phone->>School: POST /api/login (Keychain credentials -> dedicated token family)
    School-->>Phone: { access_token, refresh_token, expires_in }
    Phone->>BFF: POST /api/mobile/qr/approve (x-gradey-provider-session: tokens-only-v1)
    BFF-->>Browser: SSE status: "approved"
    Browser->>BFF: POST /api/auth/qr/challenges/:id/claim (__Host-gradey_qr cookie + Origin)
    BFF-->>Browser: Set-Cookie: __Host-gradey_session=<256b sessionToken> (HttpOnly, Secure, SameSite=Lax)<br/>{ authenticated: true, csrfToken, session }
```

### Security Properties

- **Zero sensitive data in QR codes**: QR payload is strictly `gradey://pair?v=1&c=<uuid>&t=<base64url-256b>`.
- **Browser binding (QRLJacking defense)**: Inspecting status, opening the SSE stream, and claiming an approved challenge all require constant-time SHA-256 verification of the requesting browser's `HttpOnly` `__Host-gradey_qr` cookie. Another browser cannot claim a challenge even if it knows `challengeId`.
- **60-second TTL & automatic regeneration**: Challenges expire strictly after 60 seconds and regenerate automatically on screen without a page reload.
- **Single-use & replay defense**: Redeeming a claimed challenge a second time fails (`409 Conflict`) and immediately revokes the associated web session (`challenge_replay_detected`).
- **Brute-force protection**: Sliding-window rate limiters guard challenge creation, claiming, and mobile scanning; 5 failed `qrSecret` checks permanently invalidate a challenge.
- **Encryption at rest**: Provider tokens are encrypted using AES-256-GCM (`SqliteWebDeviceStore`) or PostgreSQL `pgcrypto` AES-256 (`SupabaseWebDeviceStore` via `store_provider_secret` / `update_provider_secret`). Only SHA-256 hashes of `qrSecret`, `browserSecret`, and `sessionToken` are persisted.
- **Session rotation & theft detection**: Active web session cookies rotate every 15 minutes with a 30-second overlap grace window for concurrent tab requests. Reusing a rotated-out cookie after the grace window revokes the session immediately.
- **CSRF & hijacking protection**: State-changing browser endpoints enforce `SameSite=Lax`, `Origin` / `Sec-Fetch-Site` validation, and HMAC-SHA256 `X-CSRF-Token` verification. OS family mismatches across requests are rejected.
- **Instant remote revocation**: Revoking one or all web sessions in `Settings → Linked Devices` deletes the encrypted provider secret, marks `revoked_at`, and pushes a `revoked` SSE event to sign out open browser tabs immediately.
- **Gateway proof, not trusted ids**: When a session cookie authenticates, `web-bff-gateway` signs a 15-minute session assertion (HMAC-SHA256, key derived from `PROVIDER_SECRET_KEY`, which never leaves Supabase). Every later session or account call must present that assertion, or the app's Gradey ID token for linked-device management, and the gateway takes the user and session from it. A leaked `WEB_BFF_GATEWAY_SECRET` alone therefore cannot name a user or read anyone's school tokens. Only the boolean `session-active` stream check still goes by session id.

---

## 3. Repository Structure

| Path | Responsibility |
| --- | --- |
| `web/src/shared/` | Shared TypeScript domain models, `GradeMath`, `AbsenceRisk`, `TimetableMapper`, and EN/CS localization catalog |
| `web/src/server/` | Hono BFF HTTP server, QR pairing state machine, AES-256-GCM / Supabase stores, security primitives, and Bakaláři/EduPage proxy |
| `web/src/client/` | React 19 desktop-first SPA (`QRLoginScreen`, `Today`, `Marks`, `Timetable`, `Absence`, `Homework`, `Settings`) |
| `web/src/server/connector/` | Remote MCP server for AI assistants: OAuth 2.1 endpoints, sealed tokens, and the read-only school tools |
| `web/tests/` | Vitest security suite, session rotation/revocation tests, and end-to-end pairing + Bakaláři proxy tests |
| `supabase/migrations/20261125183000_gradey_web_device_linking.sql` | PostgreSQL `web_sessions` & `web_pairing_challenges` tables, RLS, secret cleanup trigger, and atomic revocation RPCs |
| `supabase/functions/web-linked-devices/` | Supabase Edge Function endpoint for mobile device management & QR approval |
| `Gradely/Platform/LinkedWebDeviceService.swift` | Mobile QR parser, dedicated Bakaláři session minting, API client, and `LinkedDevicesViewModel` |
| `Gradely/Views/LinkedDevicesView.swift` | Mobile `Settings → Linked Devices` screen, AVFoundation QR scanner, and pairing confirmation sheet |

---

## 4. Environment Variables

### Web Server (`web/.env` or container environment)

| Variable | Required | Description |
| --- | --- | --- |
| `WEB_BFF_GATEWAY_SECRET` | **Recommended** | Shared random secret (`>= 32` chars) authenticating the web BFF to the `web-bff-gateway` Supabase Edge Function so `PROVIDER_SECRET_KEY` and `SUPABASE_SERVICE_ROLE_KEY` never leave Supabase. |
| `GRADEY_WEB_CSRF_SECRET` | Optional | Separate random secret (`>= 32` chars) for HMAC CSRF derivation; when unset, a key is derived (HKDF) from `WEB_BFF_GATEWAY_SECRET` or `PROVIDER_SECRET_KEY`, never the raw secret. |
| `SUPABASE_URL` | **Yes** (prod) | Hosted Gradey Supabase URL (`https://<project-ref>.supabase.co`). |
| `SUPABASE_ANON_KEY` | **Yes** (prod) | Client-safe Supabase publishable/anon key. |
| `PROVIDER_SECRET_KEY` | Optional | Only required for direct `SupabaseWebDeviceStore` or standalone `SqliteWebDeviceStore` modes when `WEB_BFF_GATEWAY_SECRET` is not used. |
| `SUPABASE_SERVICE_ROLE_KEY` | Optional | Enables direct `SupabaseWebDeviceStore` when `WEB_BFF_GATEWAY_SECRET` is omitted. |
| `GRADEY_WEB_ALLOWED_ORIGINS` | Recommended | Comma-separated allowed browser origins (production: `https://gradey.openside.tech`). |
| `PORT` | Optional | HTTP listening port (defaults to `8787`). |
| `GRADEY_CONNECTOR_PUBLIC` | Optional | Set to exactly `true` to let all accounts connect after individual approval. Otherwise the list and eligible TestFlight sessions apply. |
| `GRADEY_CONNECTOR_USER_IDS` | Optional | Comma-separated Gradey user IDs for restricted rollout. The legacy wildcard `*` also enables all accounts. |
| `GRADEY_GEMINI_REDIRECT_URIS` | Optional | Empty keeps Gemini off. Takes complete return addresses copied from Gemini, comma-separated, or the single pattern `https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-*`, which admits every user's custom app. |
| `GRADEY_WEB_PUBLIC_ORIGIN` | Optional | Public origin used as the OAuth issuer and MCP resource; defaults to the first `GRADEY_WEB_ALLOWED_ORIGINS` entry. |
| `GRADEY_CONNECTOR_OTHER_ORIGINS` | Optional | Further origins of the same server that use their own address as issuer and resource (production: `https://gradey.eu`). |

### iOS / macOS App (`Config/Secrets.xcconfig`)

| Setting | Required | Description |
| --- | --- | --- |
| `GRADEY_WEB_URL` | Optional | Base HTTPS URL of the deployed Gradey for Web BFF (`https:/$()/gradey.openside.tech`). When omitted, mobile falls back to `$(SUPABASE_URL)/functions/v1/web-linked-devices` sharing the same PostgreSQL tables. |

---

## 5. Local Development & Deployment

### Local Development

```sh
cd web
cp .env.example .env
# Populate SUPABASE_URL, SUPABASE_ANON_KEY, and PROVIDER_SECRET_KEY in .env
npm install

# Terminal 1: start the BFF API server on :8787
npm run dev

# Terminal 2: start Vite dev server on http://localhost:5173 (proxies /api -> :8787)
npm run dev:client
```

### Running Tests

```sh
# Web security, revocation, and E2E pairing tests
cd web && npm test

# Supabase shared sanitizer & Edge Function checks
deno test supabase/functions/_shared/
deno check supabase/functions/web-linked-devices/index.ts
```

### Production Deployment

1. **Apply database migration & deploy Edge Functions**:
   ```sh
   supabase db push
   supabase secrets set WEB_BFF_GATEWAY_SECRET="$(openssl rand -base64 36)"
   supabase functions deploy web-linked-devices
   supabase functions deploy web-bff-gateway --no-verify-jwt
   supabase functions deploy request-data-export
   ```
2. **Deploy Gradey for Web to Vercel** (production: **https://gradey.openside.tech**, Vercel project `gradey-for-web` in the `filip-bukovinas-projects` team, live since 2 December 2026):
   ```sh
   cd web
   npm ci
   npm run build:vercel            # Vite client + bundled API function into .vercel/output
   npx vercel link --project gradey-for-web
   npx vercel deploy --prebuilt --prod
   ```
   `scripts/build-vercel.mjs` writes Vercel's Build Output API layout: the client goes to the CDN with the same security headers `src/server/app.ts` sets, and `/api/*` (including the SSE streams) runs `src/server/vercel.ts` as one Node function in `fra1`. Both share `src/server/config.ts` with the Node server, and browser and API stay on one HTTPS origin, so `__Host-gradey_qr` and `__Host-gradey_session` remain strict first-party `HttpOnly; Secure; SameSite=Lax` cookies. Production env vars live in the Vercel project: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `WEB_BFF_GATEWAY_SECRET` (must equal the Supabase secret), `GRADEY_WEB_CSRF_SECRET`, `GRADEY_WEB_ALLOWED_ORIGINS=https://gradey.openside.tech` and `NODE_ENV=production`. `gradey.openside.tech` is a CNAME at the openside.tech DNS (Namify/orderbox) to Vercel; the earlier Gradey 2.0 landing page is still deployed as project `temporary-swift-quartz-w2ctr4t`.

   The long-running Node server still works for local or self-hosted runs (Node 22+ behind TLS):
   ```sh
   cd web
   npm ci
   npm run build
   NODE_ENV=production npm start
   ```
3. **Mobile build** (`Config/Secrets.xcconfig`): `GRADEY_WEB_URL` stays empty, so the app approves QR codes through the `web-linked-devices` Edge Function and the web BFF picks the status up by polling the store every 1.2 s. Setting `GRADEY_WEB_URL = https:/$()/gradey.openside.tech` would send mobile calls to the BFF directly instead. The Web & Apps screen names gradey.openside.tech in its instructions.

---

## 6. AI Assistants (MCP Connector)

ChatGPT, Claude and other MCP clients can read the student's school data through `https://gradey.eu/mcp` or `https://gradey.openside.tech/mcp` (Streamable HTTP, stateless, JSON responses). Both lead to the same server. Each names itself in the metadata, and a connection made at one works at the other, so neither can be dropped while assistants use it. The code lives in `web/src/server/connector/`.

- **Discovery**: `/.well-known/oauth-protected-resource[/mcp]` (RFC 9728) names the resource `<origin>/mcp` and this origin as its authorization server; `/.well-known/oauth-authorization-server` (RFC 8414) lists the endpoints. A request without a token gets `401` with `WWW-Authenticate: Bearer resource_metadata=…`.
- **Registration**: `POST /api/oauth/register` (RFC 7591) is stateless. The client id is the signed registration (name, redirect URIs, auth method); a confidential client's secret is an HMAC of its id. Redirect URIs must be `https` or loopback `http` (any port, RFC 8252), at most 10 per client. Google's redirect hosts are refused unless `GRADEY_GEMINI_REDIRECT_URIS` admits the project.
- **Consent is QR pairing**: `GET /api/oauth/authorize` checks the client, redirect URI, PKCE (S256 only) and `resource`, then sends the browser to `/connect` with the request sealed. That page creates an ordinary pairing challenge labelled `ChatGPT (chatgpt.com)` (client name and redirect host), so the phone shows who is asking, and offers an “Open Gradey” link with the `gradey://pair` URL for phones. After the app approves it (with the confirmation code when the app sends one), `/api/oauth/connect/complete` claims the challenge, checks the account list and the signed TestFlight approval described below (a disallowed session is revoked at once), and redirects back with an authorization code.
- **Tokens hold the session, sealed**: The authorization code (2 min, single use per instance, PKCE-bound), access token (1 h) and refresh token are AES-256-GCM sealed by the BFF with keys derived from `GRADEY_WEB_CSRF_SECRET`; each kind has its own associated data, so one can't stand in for another. Inside is the connector's own web session token. Connector sessions never rotate (their user agent family is `connector:desktop`), so a retried old access token can't trigger rotated-token reuse detection. Every MCP request and refresh authenticates that session through the gateway, so removing the connector in **Settings → Web & Apps** ends access immediately; the 14-day idle and 30-day maximum session lifetimes apply. Each refresh returns a new refresh token, and reusing an old one ends the connection. Google's clients authenticate with a secret and keep one refresh token.
- **Revocation**: `POST /api/oauth/revoke` (RFC 7009) ends the connection when an assistant sends its refresh token. Google may send either token. The metadata lists the endpoint only while Gemini is on.
- **Gemini Apps**: off while `GRADEY_GEMINI_REDIRECT_URIS` is empty. Many Google projects share the redirect host, so the server never trusts the domain. Each Gemini user has a different address, so production uses the one supported pattern, `https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-*`. A regular Google Cloud project ID can't contain an underscore, but Google doesn't document the prefix. All addresses of one client must share the same ID. Codes never go to Google's sandbox or test hosts. Emptying the setting also stops existing connections. Google offers custom apps to adults aged 18+, in English and with a personal account ([Gemini help](https://support.google.com/gemini/answer/17209137?hl=en), [OAuth requirements](https://developers.google.com/connected-apps/mcp/oauth)).
- **Tools** (all `readOnlyHint`): `get_overview`, `get_marks`, `simulate_marks`, `get_timetable`, `get_absence`, `get_homework`. They reuse `SchoolProviderProxy` and the `schoolMath.ts` averages and absence risk.
- **Parallel tool calls**: two instances can redeem the same single-use Bakaláři refresh token. The loser re-reads the stored secret for up to 2.5 s before revoking, and uses the tokens the winner saved.
- **Public beta** – Production uses `GRADEY_CONNECTOR_PUBLIC=true`. This opens enrolment only. Every assistant still needs its own approved session. To restore the restricted rollout, turn the flag off and redeploy with the original account list. Verify `connectorEnrollment` on `/api/health` and check that anonymous MCP requests still return 401.
- **Directory listing** – The [setup guide](https://gradey.openside.tech/assistants) covers custom connections. Before submitting to the ChatGPT directory, verify provider authorization and review [OpenAI's plugin guidelines, section 3.5](https://developers.openai.com/plugins/plugin-guidelines) on unofficial connectors.


## Connection identity in 2.11 (6)

The mobile list, challenge preview and approval response share `connectionKind`, `connectorHost` and `connectorVerified`. The app groups entries without a known type under Connections. It shows a service logo only for a verified connector with a matching redirect host. The server keeps returning the original display fields for older releases. Deploy both `web-linked-devices` and `web-bff-gateway` when changing this contract. The first serves the app and the second feeds the web account hub.

[Claude’s mark](https://claude.ai/favicon.svg) belongs to Anthropic. [ChatGPT’s mark](https://chatgpt.com/cdn/assets/startup-v2/optimized/assets/favicon.6a33781f61.svg) belongs to OpenAI. The app and the web client bundle the original paths locally. ChatGPT uses the foreground color for light and dark appearances.


## Internal iOS beta 2.11 (7)

The internal archive enables `GRADEY_INTERNAL_BETA`. For an assistant approved in that build, Gradey includes the StoreKit signed app transaction in the request to its own Edge Function. It never includes the transaction in the OAuth redirect or the assistant response. The server verifies the transaction with the [Apple library](https://github.com/apple/app-store-server-library-node) and [Apple Root CA G3](https://www.apple.com/certificateauthority/), the Gradey bundle ID, sandbox environment, beta version and receipt date. Review the version check in `_shared/connector-beta.ts` with each new build.

Only a verified Claude, ChatGPT or Gemini redirect can receive the beta exception. `web_sessions.connector_testflight` holds the decision for that connection. The app transaction is discarded. The normal Gradey ID, school account, consent and code checks still apply. The gateway returns the decision only in the authenticated session record. The BFF checks it on completion, token exchange, refresh and MCP calls. Existing accounts listed in `GRADEY_CONNECTOR_USER_IDS` keep their access.

The Club push capability is separate. `register-device` records it on the installation and clears it on a registration from an older app. It grants no membership or rewards. The beta leaves the global Club notifications switch off.

## Private ChatGPT review account

The optional reviewer login is served only when `GRADEY_MCP_REVIEW_HASH` contains the SHA-256 digest of a random, high-entropy password and the Supabase gateway is configured. Keep the password in the operator’s keychain and the private review form. Never put it in a plugin file, a URL, a recording or a commit.

1. Apply `20261215155013_gradey_mcp_review_grants.sql` and deploy `mcp-review-grants` with its BFF header authentication. The table denies student and anonymous roles access. Only the server can check and rotate the hashed grants.
2. Set the digest on the production web project and deploy. Open `/api/oauth/reviewer` in the same browser profile that will connect ChatGPT. Sign in with the dedicated account.
3. Start OAuth from ChatGPT within 15 minutes. Confirm **Allow sample data**. This clears the sign-in cookie. The private page is unlinked and marked noindex. The normal iPhone flow stays in place for everyone without the temporary cookie and for other OAuth clients.
4. Verify all six tools return `sampleData: true` using the fictional Gradey Demo School. The sample adapter cannot access the provider or student store. Review codes and tokens use a separate key derived from the review digest and the server secret. Grants expire after 30 days at most. Expired entries are removed on the next grant creation.
5. Rotate the high-entropy password and digest together or remove the digest and redeploy to stop review access. Update the private dashboard credentials after a rotation. For immediate revocation of existing grants, mark only the corresponding rows in `gradey_mcp_review_grants` revoked. The ordinary pairing and MCP enrolment settings are independent.
