# Gradey MCP App

**Endpoint:** `https://gradey.openside.tech/mcp`

**Status:** implementation and submission preparation; not submitted. Gradey is an unofficial school system client.

Gradey adds a read-only school connection to ChatGPT or Claude. It can read marks, a timetable, absences and homework, estimate a what-if average, and explain configured absence limits. It cannot change records or submit homework. Averages are estimates, not official final grades.

## Connect and revoke

1. In ChatGPT, go to Settings → Apps and use Developer Mode / create a custom app if your account supports it. In Claude, go to Settings → Connectors → Add custom connector. Enter the endpoint above.
2. Open the authorization screen on a second screen. In Gradey on iPhone, open Settings → Linked Devices → Link a Device and scan the QR code.
3. Review the AI provider and the listed school data and approve only if you want that provider to process it. The connection completes in the AI app; then ask about your school records.
4. To disconnect, revoke that entry under **AI connectors** in Gradey’s Linked Devices. Disconnect in ChatGPT or Claude too if you want to remove the entry there. Revocation stops future reads but does not delete past chats or data already received by the provider.

See the [bilingual help-center draft](GradeyMCPHelp.md) and [reviewer setup](../integrations/review/reviewer-setup.md).

## Implementation and configuration

- The existing Hono BFF owns MCP, discovery and OAuth. Existing browser cookies cannot authorize the MCP endpoint, and connector bearer tokens are not browser cookies. Production OAuth persistence requires the existing Supabase Edge gateway configuration and the new migration; SQLite/direct-Supabase modes are still browser-only.
- The phone authorizes a new linked-device session, separate from the phone and browser token families. School credentials remain on the phone; the approval function accepts only sanitized provider tokens, encrypted within Supabase. A demo session has no user, school secret or real provider calls.
- The registered resource is the full MCP URL. Auth codes expire after 2 minutes; access tokens after 10 minutes. Refresh tokens rotate, and reuse revokes the entire session. School sessions expire after 30 days, demo sessions after one day. Revocation removes provider secrets and invalidates tokens.
- Demo is opt-in via `GRADEY_DEMO_ENABLED=true` and env-only `GRADEY_DEMO_USERNAME` / `GRADEY_DEMO_PASSWORD`. The OpenAI challenge returns the exact plain-text `OPENAI_APPS_CHALLENGE_TOKEN` at `/.well-known/openai-apps-challenge`. None of these values belong in git.
- Tests and checks: `cd web && npm run typecheck && npm test`. Package the single-file UI and inspect Vercel routing with `npm run build:vercel`. From the root, `deno test supabase/functions/_shared/` and `deno check supabase/functions/web-linked-devices/index.ts supabase/functions/web-bff-gateway/index.ts`. Build the draft ZIP with `Scripts/build-openai-plugin.sh`.

## Directory and protocol notes

- [MCP Apps](https://apps.extensions.modelcontextprotocol.io/api/) uses `text/html;profile=mcp-app` for HTML resources, with `_meta.ui` and the MCP Apps bridge. The views need no external network access.
- OpenAI’s Apps SDK URLs now redirect to [Plugins submission](https://developers.openai.com/plugins/deploy/submission), [ChatGPT UI](https://developers.openai.com/plugins/build/chatgpt-ui), and [Plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines). Reusable MCP configuration belongs in `mcp.json`: ZIPs containing `apps/`, `.app.json`, or lifecycle hooks cannot currently be submitted. No reviewer credentials or instructions go in the ZIP. The `publication` metadata has CZ/SK targeting and a Czech translation; English is the base. Importing translations does not yet change the visible directory text.
- [OpenAI authentication](https://developers.openai.com/plugins/build/auth) prefers CIMD and supports DCR fallback. With issuer identification, ChatGPT’s stable callback is `https://chatgpt.com/connector_platform_oauth_redirect`; docs also describe callback-ID paths under `https://chatgpt.com/connector/oauth/`. Confirm actual callback details in the management page before submission.
- [Claude authentication](https://claude.com/docs/connectors/building/authentication) prefers CIMD for growing public connectors and falls back to DCR. It requires the CIMD flag and `none` in token endpoint methods for public-client CIMD. Hosted Claude uses `https://claude.ai/api/mcp/auth_callback`; Claude Code uses a registered loopback path with a dynamically selected port. See the [Claude worksheet](../integrations/review/claude-submission.md).

## Open gaps

- **OpenAI directory eligibility:** the current guidelines explicitly exclude plugins primarily functioning as unofficial third-party connectors. Do not submit without resolving the policy and provider authorization; custom connection and directory approval are separate. Claude also requires APIs you own or legitimately proxy. Keep the unofficial status visible.
- **Live host verification:** ChatGPT, Claude, and the final directory wizard have not been tested against a deployed instance. Workflow availability depends on account age, region and host settings. Gradey’s connector copy is not directed to under-13s; confirm workspace and parental requirements where applicable. In-memory BFF rate limiting is per runtime instance, not globally coordinated.
- **EduPage:** connectors support marks, weekly timetable and daily absences. Homework and per-subject absence thresholds are unavailable in the existing EduPage integration. Live provider and iPhone MFA approval still need verification. Do not imply complete EduPage support in any listing.
- **Release assets and privacy:** capture real host screenshots from the synthetic demo and publish reviewed privacy/help copy before listing. Current policy edits and help article are drafts only.
- **iOS and production migration:** neither Xcode compilation/device verification nor production migration execution was performed for this branch.
