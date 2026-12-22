import { SoftAuthenticator } from "../../../web/tests/helpers/softAuthenticator.ts";
import { ProviderAuthenticationError } from "./bakalari-provider-session.ts";
import {
  finishWebPasskeyLogin,
  type GradeyPasskeyRow,
  newWebAuthnUserId,
  type GradeyPasskeyStore,
  type LinkedAccountRow,
  type NewGradeyPasskey,
  type PasskeyChallengeRow,
  type PasskeyChallengeStore,
  personalRegistrationOptions,
  type WebPasskeyLoginDeps,
} from "./gradey-passkeys.ts";
import { alertDeviceLabel, PASSKEY_ALERT_KEYS, type PasskeyAlert, passkeyAlertPayload } from "./passkey-alerts.ts";
import {
  handlePasskeySignIn,
  MAX_LOGIN_CHALLENGES_PER_CLIENT_PER_MINUTE,
  MAX_LOGIN_CHALLENGES_PER_MINUTE,
} from "./passkey-sign-in.ts";
import { sanitizeProviderSecret } from "./provider-secret.ts";
import {
  handleSchoolPasskeyAction,
  schoolPasskeysAllowedFor,
  TOKENS_ONLY_HEADER,
  TOKENS_ONLY_VALUE,
} from "./school-passkeys.ts";
import {
  type KeepAliveStore,
  keepSchoolPasskeysAlive,
  RESTORE_MAX_FAILED_REFRESHES,
  RESTORE_STALE_AFTER_MS,
  restoreRetryAt,
} from "./school-passkeys-keepalive.ts";
import { verifyPasskeyRegistration } from "./webauthn.ts";

const RP = { rpID: "gradey.openside.tech", origins: ["https://gradey.openside.tech"] };
const ORIGIN = "https://gradey.openside.tech";
const SCHOOL = "https://bakalari.skola.example.cz/";
const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const ALICE_SCHOOL = "aaaaaaaa-0000-4000-8000-000000000001";
const BOB_SCHOOL = "bbbbbbbb-0000-4000-8000-000000000001";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal(actual: unknown, expected: unknown, message: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

interface Slot {
  id: string;
  user_id: string;
  linked_account_id: string;
  secret_id: string | null;
  armed_at: string | null;
  refreshed_at: string | null;
  lease_until: string | null;
  disarm_reason: string | null;
  checked_in_at: string;
  last_used_at: string | null;
  failed_refreshes: number;
  next_refresh_at: string | null;
}

/** What school_sign_in_slots_reset_refresh_failures and a finished refresh set. */
const FRESH_RECORD = { failed_refreshes: 0, next_refresh_at: null };

/**
 * In-memory mirror of the tables and RPCs in 20261210220000_gradey_passkeys.sql
 * and 20261213170200_school_sign_in_refresh_backoff.sql.
 */
class MemoryStore implements GradeyPasskeyStore, PasskeyChallengeStore, KeepAliveStore {
  passkeys: GradeyPasskeyRow[] = [];
  handles = new Map<string, string>();
  slots: Slot[] = [];
  challenges: (PasskeyChallengeRow & { expires_at: string; used_at: string | null })[] = [];
  secrets = new Map<string, Record<string, unknown>>();
  accounts: LinkedAccountRow[] = [];
  busy = false;
  now = new Date("2026-12-10T10:00:00Z");
  private seq = 0;

  id() {
    this.seq += 1;
    return `00000000-0000-4000-8000-${String(this.seq).padStart(12, "0")}`;
  }

  async listPasskeys(userId: string) {
    return this.passkeys.filter((row) => row.user_id === userId);
  }
  async findPasskey(credentialId: string) {
    return this.passkeys.find((row) => row.credential_id === credentialId) ?? null;
  }
  async userHandle(userId: string) {
    if (!this.handles.has(userId)) this.handles.set(userId, newWebAuthnUserId());
    return this.handles.get(userId)!;
  }
  async insertPasskey(passkey: NewGradeyPasskey) {
    if (this.passkeys.some((row) => row.credential_id === passkey.credential_id)) return "exists" as const;
    const row: GradeyPasskeyRow = { ...passkey, id: this.id(), created_at: this.now.toISOString(), last_used_at: null };
    this.passkeys.push(row);
    return row;
  }
  async recordUse(passkeyId: string, counter: number, backedUp: boolean, nowIso: string) {
    const row = this.passkeys.find((passkey) => passkey.id === passkeyId)!;
    Object.assign(row, { sign_count: counter, backed_up: backedUp, last_used_at: nowIso });
  }
  async deletePasskey(passkeyId: string, userId: string) {
    const index = this.passkeys.findIndex((passkey) => passkey.id === passkeyId && passkey.user_id === userId);
    if (index < 0) return null;
    return this.passkeys.splice(index, 1)[0];
  }
  async linkedAccounts(userId: string) {
    return this.accounts.filter((account) => account.user_id === userId);
  }
  async listSlots(userId: string) {
    return this.slots.filter((slot) => slot.user_id === userId);
  }
  async checkIn(userId: string, nowIso: string) {
    for (const slot of this.slots) if (slot.user_id === userId) slot.checked_in_at = nowIso;
  }
  async arm(userId: string, linkedAccountId: string, payload: Record<string, unknown>) {
    if (!this.accounts.some((account) => account.id === linkedAccountId && account.user_id === userId)) return false;
    let slot = this.slots.find((row) => row.linked_account_id === linkedAccountId);
    if (!slot) {
      slot = {
        id: this.id(),
        user_id: userId,
        linked_account_id: linkedAccountId,
        secret_id: null,
        armed_at: null,
        refreshed_at: null,
        lease_until: null,
        disarm_reason: null,
        checked_in_at: this.now.toISOString(),
        last_used_at: null,
        failed_refreshes: 0,
        next_refresh_at: null,
      };
      this.slots.push(slot);
    }
    if (slot.secret_id) return false;
    const secretId = this.id();
    // store_provider_secret runs everything through the sanitizer.
    this.secrets.set(secretId, sanitizeProviderSecret(payload));
    Object.assign(slot, {
      secret_id: secretId,
      armed_at: this.now.toISOString(),
      refreshed_at: this.now.toISOString(),
      ...FRESH_RECORD,
    });
    return true;
  }
  async take(userId: string) {
    const slot = this.slots.find((row) => row.user_id === userId && row.secret_id);
    if (!slot) return null;
    if (this.busy) return "busy" as const;
    const payload = this.secrets.get(slot.secret_id!)!;
    this.secrets.delete(slot.secret_id!);
    Object.assign(slot, { secret_id: null, armed_at: null, refreshed_at: null, disarm_reason: "used", ...FRESH_RECORD });
    return { linkedAccountId: slot.linked_account_id, payload };
  }
  async dropSlots(userId: string) {
    for (const slot of this.slots.filter((row) => row.user_id === userId)) {
      if (slot.secret_id) this.secrets.delete(slot.secret_id);
    }
    this.slots = this.slots.filter((row) => row.user_id !== userId);
  }

  // Challenges
  async insertChallenge(row: Omit<PasskeyChallengeRow, "id"> & { expires_at: string }) {
    const id = this.id();
    this.challenges.push({ ...row, id, used_at: null });
    return id;
  }
  async consumeChallenge(id: string, userId: string | null, purpose: string, nowIso: string) {
    const row = this.challenges.find((challenge) =>
      challenge.id === id && challenge.user_id === userId && challenge.purpose === purpose &&
      challenge.used_at == null && challenge.expires_at > nowIso
    );
    if (!row) return null;
    row.used_at = nowIso;
    return row;
  }
  async countLoginChallengesSince(sinceIso: string, clientHash?: string | null) {
    return this.challenges.filter((row) =>
      row.purpose === "login" && row.expires_at > sinceIso && (!clientHash || row.client_hash === clientHash)
    ).length;
  }

  // Keep-alive side
  async dropStale(beforeIso: string) {
    let dropped = 0;
    for (const slot of this.slots) {
      if (slot.secret_id && slot.checked_in_at < beforeIso) {
        this.secrets.delete(slot.secret_id);
        Object.assign(slot, { secret_id: null, disarm_reason: "stale", ...FRESH_RECORD });
        dropped += 1;
      }
    }
    return dropped;
  }
  async lease(limit: number, refreshedBeforeIso: string, leaseUntilIso: string) {
    const now = this.now.toISOString();
    const order = (slot: Slot) =>
      [slot.refreshed_at, slot.next_refresh_at].filter((at): at is string => at != null).sort().pop() ?? "";
    return this.slots
      .filter((slot) =>
        slot.secret_id && (slot.lease_until == null || slot.lease_until < now) &&
        (slot.next_refresh_at == null || slot.next_refresh_at <= now) &&
        (slot.refreshed_at == null || slot.refreshed_at < refreshedBeforeIso)
      )
      .sort((a, b) => order(a).localeCompare(order(b)))
      .slice(0, limit)
      .map((slot) => {
        slot.lease_until = leaseUntilIso;
        return {
          slot_id: slot.id,
          user_id: slot.user_id,
          secret_id: slot.secret_id!,
          failed_refreshes: slot.failed_refreshes,
        };
      });
  }
  async readSecret(secretId: string) {
    return this.secrets.get(secretId) ?? null;
  }
  async finish(slotId: string, secretId: string, payload: Record<string, unknown>) {
    const slot = this.slots.find((row) => row.id === slotId);
    if (!slot || slot.secret_id !== secretId || slot.lease_until == null) return false;
    this.secrets.set(secretId, sanitizeProviderSecret(payload));
    Object.assign(slot, { refreshed_at: this.now.toISOString(), lease_until: null, ...FRESH_RECORD });
    return true;
  }
  async postpone(slotId: string, secretId: string, retryAtIso: string) {
    const slot = this.slots.find((row) => row.id === slotId && row.secret_id === secretId);
    if (!slot || slot.lease_until == null) return false;
    Object.assign(slot, { failed_refreshes: slot.failed_refreshes + 1, next_refresh_at: retryAtIso, lease_until: null });
    return true;
  }
  async disarm(slotId: string, secretId: string, reason: string) {
    const slot = this.slots.find((row) => row.id === slotId && row.secret_id === secretId);
    if (!slot) return false;
    this.secrets.delete(secretId);
    Object.assign(slot, { secret_id: null, lease_until: null, disarm_reason: reason, ...FRESH_RECORD });
    return true;
  }
}

function account(id: string, userId: string, provider = "bakalari"): LinkedAccountRow {
  return {
    id,
    user_id: userId,
    provider,
    base_url: provider === "bakalari" ? SCHOOL : "https://skola.edupage.org/",
    display_name: "Filip Bukovina",
    school_name: "SPŠ Kladno",
    status: "active",
    notifications_enabled: true,
  };
}

let tokenSeq = 0;
/** What the app sends after signing in to the school on the device. */
function deviceTokens(extra: Record<string, unknown> = {}) {
  tokenSeq += 1;
  return {
    provider: "bakalari",
    baseURL: SCHOOL,
    accessToken: `access-${tokenSeq}`,
    refreshToken: `refresh-${tokenSeq}`,
    tokenType: "Bearer",
    expiresAt: "2026-12-10T11:00:00Z",
    restoreSessionEstablishedAt: "2026-12-10T10:00:00Z",
    ...extra,
  };
}

function setup(allowed: (userId: string) => boolean = () => true) {
  const store = new MemoryStore();
  store.accounts.push(account(ALICE_SCHOOL, ALICE));
  store.accounts.push(account("aaaaaaaa-0000-4000-8000-000000000002", ALICE, "eduPage"));
  store.accounts.push(account(BOB_SCHOOL, BOB));
  const rearms: string[] = [];
  const requestRearm = async (userId: string) => {
    rearms.push(userId);
  };
  const alerts: Array<{ userId: string } & PasskeyAlert> = [];
  const notify = async (userId: string, alert: PasskeyAlert) => {
    alerts.push({ userId, ...alert });
  };
  const client = { hash: "a".repeat(64) as string | null };
  const call = (userId: string, action: string, body: Record<string, unknown> = {}, tokensOnly = true) =>
    handleSchoolPasskeyAction(
      {
        store,
        challenges: store,
        rp: RP,
        userId,
        allowed: allowed(userId),
        now: store.now,
        headers: new Headers(tokensOnly ? { [TOKENS_ONLY_HEADER]: TOKENS_ONLY_VALUE } : {}),
        requestRearm,
        notify,
      },
      action,
      { action, ...body },
    );
  const signIn = (action: string, body: Record<string, unknown> = {}) =>
    handlePasskeySignIn(
      {
        store,
        challenges: store,
        rp: RP,
        allowedFor: allowed,
        mintSession: async (userId) => ({ access_token: `gradey-${userId}`, refresh_token: "r", user: { id: userId } }),
        requestRearm,
        notify,
        clientHash: client.hash,
        now: store.now,
      },
      action,
      { action, ...body },
    );
  return { store, call, signIn, rearms, alerts, client };
}

type Harness = ReturnType<typeof setup>;

/** The app makes a passkey and parks a school sign-in with it. */
// deno-lint-ignore no-explicit-any
async function appPasskey(h: Harness, userId = ALICE, accountId = ALICE_SCHOOL, tokens: any = deviceTokens()) {
  const authenticator = await SoftAuthenticator.create(RP.rpID);
  const started = await h.call(userId, "register-options");
  equal(started.status, 200, "register-options");
  // deno-lint-ignore no-explicit-any
  const options = started.body.options as any;
  const result = await h.call(userId, "register-verify", {
    challengeId: started.body.challengeId,
    response: await authenticator.register(options, ORIGIN),
    linkedAccountId: accountId,
    tokenPayload: tokens,
  });
  return { authenticator, result, options };
}

/** The web makes a passkey in a browser session (what the gateway does). */
async function webPasskey(h: Harness, userId: string, webSessionId: string) {
  const authenticator = await SoftAuthenticator.create(RP.rpID);
  const prepared = await personalRegistrationOptions(RP, h.store, userId, "Filip Bukovina");
  assert(!prepared.limit, "under the limit");
  // deno-lint-ignore no-explicit-any
  const response = await authenticator.register(prepared.options as any, ORIGIN);
  const verified = await verifyPasskeyRegistration(RP, { response, expectedChallenge: prepared.options.challenge });
  assert(verified, "web registration verifies");
  await h.store.insertPasskey({
    user_id: userId,
    credential_id: verified.credentialId,
    public_key: verified.publicKey,
    sign_count: verified.counter,
    transports: verified.transports,
    webauthn_user_id: prepared.webauthnUserId,
    device_type: verified.deviceType,
    backed_up: verified.backedUp,
    created_from: "web",
    web_session_id: webSessionId,
  });
  return { authenticator, options: prepared.options };
}

async function restore(h: Harness, authenticator: SoftAuthenticator, userId = ALICE) {
  const started = await h.call(userId, "restore-options");
  if (started.status !== 200) return started;
  // deno-lint-ignore no-explicit-any
  const options = started.body.options as any;
  return await h.call(userId, "restore-verify", {
    challengeId: started.body.challengeId,
    response: await authenticator.login(options, ORIGIN),
  });
}

interface FakeWebSession {
  id: string;
  userId: string;
  browserKeyHash: string | null;
  asleep: boolean;
  family: string;
  payload?: Record<string, unknown>;
}

/** A browser signing in with a passkey, against an in-memory web_sessions table. */
async function webLogin(
  h: Harness,
  authenticator: SoftAuthenticator,
  sessions: FakeWebSession[],
  browserKeyHash: string | null,
  allowed: (userId: string) => boolean = () => true,
  family = "safari:macos",
) {
  const deps: WebPasskeyLoginDeps = {
    rp: RP,
    store: h.store,
    nowIso: h.store.now.toISOString(),
    consumeChallenge: async () => ({ challenge: "bG9naW4tY2hhbGxlbmdl" }),
    findSleepingSession: async (userId, keyHash, hint) => {
      const mine = sessions.filter((s) => s.userId === userId && s.asleep && s.family === family);
      const own = mine.find((s) => keyHash && s.browserKeyHash === keyHash);
      if (own) return { id: own.id, byKey: true };
      const hinted = mine.find((s) => s.id === hint);
      return hinted ? { id: hinted.id, byKey: false } : null;
    },
    wakeSession: async (sessionId, keyHash) => {
      const session = sessions.find((s) => s.id === sessionId)!;
      session.asleep = false;
      session.browserKeyHash = keyHash ?? session.browserKeyHash;
      return { sessionToken: `woken-${sessionId}`, csrfToken: "c", session: { id: sessionId } };
    },
    createSessionFromSchoolSignIn: async ({ userId, payload, browserKeyHash: keyHash }) => {
      const id = h.store.id();
      sessions.push({ id, userId, browserKeyHash: keyHash, asleep: false, family, payload });
      return { sessionToken: `new-${id}`, csrfToken: "c", session: { id } };
    },
    schoolSignInAllowed: allowed,
    requestRearm: async (userId) => {
      h.rearms.push(userId);
    },
    notify: async (userId, alert) => {
      h.alerts.push({ userId, ...alert });
    },
  };
  const response = await authenticator.login({ challenge: "bG9naW4tY2hhbGxlbmdl", rpId: RP.rpID }, ORIGIN);
  return await finishWebPasskeyLogin(deps, {
    response,
    browserKeyHash,
    device: { userAgentFamily: family, browserName: "Safari", osName: "macOS", deviceLabel: "Safari · macOS" },
  });
}

Deno.test("an app passkey hands the waiting school sign-in to a new device once", async () => {
  const h = setup();
  const tokens = deviceTokens();
  const { authenticator, result, options } = await appPasskey(h, ALICE, ALICE_SCHOOL, tokens);
  equal(result.status, 200, "register-verify");
  equal(result.body.armed, true, "parked with the passkey");
  equal(options.user.name, "Filip Bukovina · Gradey", "passkey name");
  equal(options.authenticatorSelection.residentKey, "required", "discoverable");

  const status = await h.call(ALICE, "status");
  // deno-lint-ignore no-explicit-any
  const body = status.body as any;
  equal(body.passkeys.length, 1, "one passkey");
  equal(body.passkeys[0].createdFrom, "app", "made in the app");
  equal(body.signIns, [{
    linkedAccountId: ALICE_SCHOOL,
    displayName: "Filip Bukovina",
    schoolName: "SPŠ Kladno",
    ready: true,
    lastUsedAt: null,
  }], "one Bakaláři account, ready");

  const started = await h.call(ALICE, "restore-options");
  // deno-lint-ignore no-explicit-any
  equal((started.body.options as any).allowCredentials.map((c: any) => c.id), [authenticator.id], "only this person's passkeys");
  const restored = await h.call(ALICE, "restore-verify", {
    challengeId: started.body.challengeId,
    // deno-lint-ignore no-explicit-any
    response: await authenticator.login(started.body.options as any, ORIGIN),
  });
  equal(restored.status, 200, "restore-verify");
  // deno-lint-ignore no-explicit-any
  const school = restored.body.school as any;
  equal(school.accessToken, tokens.accessToken, "access token handed over");
  equal(school.refreshToken, tokens.refreshToken, "refresh token handed over");
  // deno-lint-ignore no-explicit-any
  equal((restored.body.linkedAccount as any).id, ALICE_SCHOOL, "linked account");
  equal(h.store.secrets.size, 0, "the server forgot the handed-over tokens");
  equal(h.rearms, [ALICE], "asked the password devices for a new one");

  const again = await restore(h, authenticator);
  equal(again.status, 404, "nothing waiting any more");
  equal(again.body.code, "no_ready_passkey", "code");
});

Deno.test("a device with the password parks a new sign-in without Face ID", async () => {
  const h = setup();
  const { authenticator } = await appPasskey(h);
  equal((await restore(h, authenticator)).status, 200, "first restore");
  const armed = await h.call(ALICE, "arm", { linkedAccountId: ALICE_SCHOOL, tokenPayload: deviceTokens() });
  equal(armed.body, { armed: true }, "armed");
  const twice = await h.call(ALICE, "rearm", { linkedAccountId: ALICE_SCHOOL, tokenPayload: deviceTokens() });
  equal(twice.body, { armed: false, reason: "already_ready" }, "a second device does not replace it");
  equal((await restore(h, authenticator)).status, 200, "second restore");
  const noPasskey = await h.call(BOB, "arm", { linkedAccountId: BOB_SCHOOL, tokenPayload: deviceTokens() });
  equal(noPasskey.body.code, "no_passkey", "nothing is parked without a passkey to guard it");
  const notMine = await h.call(ALICE, "arm", { linkedAccountId: BOB_SCHOOL, tokenPayload: deviceTokens() });
  equal(notMine.body.code, "school_account_unknown", "only the person's own school account");
});

Deno.test("an app passkey signs a new browser in from the waiting sign-in", async () => {
  const h = setup();
  const { authenticator } = await appPasskey(h);
  const sessions: FakeWebSession[] = [];
  const result = await webLogin(h, authenticator, sessions, "key-school-pc");
  assert(result.ok, `web sign-in: ${JSON.stringify(result)}`);
  equal(result.via, "school_sign_in", "opened from the waiting sign-in");
  equal(sessions.length, 1, "one new browser session");
  const payload = sessions[0].payload!;
  assert(typeof payload.webSessionEstablishedAt === "string", "marked as a web family");
  assert(!("restoreSessionEstablishedAt" in payload), "no restore marker left");
  equal(sessions[0].browserKeyHash, "key-school-pc", "remembers this browser");
  equal(h.store.secrets.size, 0, "the parked family moved to the browser");
  equal(h.rearms, [ALICE], "asked for a new one");

  // Another browser right away: nothing waiting yet, but the passkey stays.
  const other = await webLogin(h, authenticator, sessions, "key-other");
  assert(!other.ok, "second browser waits");
  equal(other.code, "passkey_not_ready", "not ready yet");
  equal(h.rearms, [ALICE, ALICE], "asked again");
  equal(h.store.passkeys.length, 1, "passkey kept");
});

Deno.test("a sleeping browser wakes with any passkey and keeps the waiting sign-in", async () => {
  const h = setup();
  const { authenticator } = await appPasskey(h);
  const sessions: FakeWebSession[] = [{
    id: "web-1",
    userId: ALICE,
    browserKeyHash: "key-home",
    asleep: true,
    family: "safari:macos",
  }];
  const result = await webLogin(h, authenticator, sessions, "key-home");
  assert(result.ok && result.via === "woken", "woke its own session");
  equal(h.store.secrets.size, 1, "waiting sign-in untouched");
  equal(h.rearms, [], "no rearm needed");
});

Deno.test("people off the rollout list only wake their own browsers", async () => {
  const h = setup((userId) => userId === BOB);
  await h.store.arm(ALICE, ALICE_SCHOOL, deviceTokens());
  const { authenticator } = await webPasskey(h, ALICE, "web-alice");
  const sessions: FakeWebSession[] = [];
  const result = await webLogin(h, authenticator, sessions, "key-new", () => false);
  assert(!result.ok, "no new browser");
  equal(result.code, "passkey_no_browser", "asks for a QR code");
  equal(h.store.secrets.size, 1, "nothing taken");

  sessions.push({ id: "web-alice", userId: ALICE, browserKeyHash: null, asleep: true, family: "safari:macos" });
  const woken = await webLogin(h, authenticator, sessions, null, () => false);
  assert(woken.ok && woken.via === "woken", "the browser the passkey was saved in still wakes");
  equal(h.alerts, [{ userId: ALICE, event: "web_sign_in", device: "Safari · macOS" }], "woken by hint: told");
});

Deno.test("a web passkey never opens a new browser from the waiting sign-in", async () => {
  const h = setup();
  await h.store.arm(ALICE, ALICE_SCHOOL, deviceTokens());
  const { authenticator } = await webPasskey(h, ALICE, "web-alice");
  const sessions: FakeWebSession[] = [];
  const result = await webLogin(h, authenticator, sessions, "key-mallory");
  assert(!result.ok, "no new browser");
  equal(result.code, "passkey_no_browser", "asks for a QR code");
  equal(result.status, 409, "status");
  equal(sessions.length, 0, "no session opened");
  equal(h.store.secrets.size, 1, "the waiting sign-in stays for the app");
  equal(h.rearms, [], "nothing taken, nothing to rearm");
  equal(h.alerts, [], "no browser signed in");

  sessions.push({ id: "web-alice", userId: ALICE, browserKeyHash: "key-alice", asleep: true, family: "safari:macos" });
  const woken = await webLogin(h, authenticator, sessions, "key-alice");
  assert(woken.ok && woken.via === "woken", "its own browser still wakes");
  equal(sessions.length, 1, "still only that session");
  equal(h.store.secrets.size, 1, "waiting sign-in untouched");
});

Deno.test("waking a session from a browser without its key is reported, its own browser is not", async () => {
  const h = setup();
  const { authenticator } = await webPasskey(h, ALICE, "web-home");
  const sessions: FakeWebSession[] = [{
    id: "web-home",
    userId: ALICE,
    browserKeyHash: "key-home",
    asleep: true,
    family: "safari:macos",
  }];
  const home = await webLogin(h, authenticator, sessions, "key-home", () => false);
  assert(home.ok && home.via === "woken", "its own browser wakes it");
  equal(h.alerts, [], "waking your own browser is not news");

  sessions[0].asleep = true;
  const other = await webLogin(h, authenticator, sessions, "key-other", () => false);
  assert(other.ok && other.via === "woken", "the passkey's hint still wakes it");
  equal(h.alerts, [{ userId: ALICE, event: "web_sign_in", device: "Safari · macOS" }], "and the person is told");
});

Deno.test("the person hears about every new browser, device and passkey", async () => {
  const h = setup();
  const { authenticator } = await appPasskey(h);
  equal(h.alerts, [{ userId: ALICE, event: "passkey_added" }], "passkey added");

  const sessions: FakeWebSession[] = [];
  const web = await webLogin(h, authenticator, sessions, "key-school-pc");
  assert(web.ok && web.via === "school_sign_in", "new browser");
  equal(h.alerts.at(-1), { userId: ALICE, event: "web_sign_in", device: "Safari · macOS" }, "new browser told");

  sessions[0].asleep = true;
  const count = h.alerts.length;
  const again = await webLogin(h, authenticator, sessions, "key-school-pc");
  assert(again.ok && again.via === "woken", "same browser wakes");
  equal(h.alerts.length, count, "own browser waking: no alert");

  await h.call(ALICE, "arm", { linkedAccountId: ALICE_SCHOOL, tokenPayload: deviceTokens() });
  const started = await h.signIn("options");
  const app = await h.signIn("verify", {
    challengeId: started.body.challengeId,
    // deno-lint-ignore no-explicit-any
    response: await authenticator.login(started.body.options as any, ORIGIN),
  });
  equal(app.status, 200, "new device signed in");
  equal(h.alerts.at(-1), { userId: ALICE, event: "device_sign_in" }, "new device told");

  await h.call(ALICE, "arm", { linkedAccountId: ALICE_SCHOOL, tokenPayload: deviceTokens() });
  const restored = await restore(h, authenticator);
  equal(restored.status, 200, "school step on a device signed in with Apple");
  equal(h.alerts.at(-1), { userId: ALICE, event: "device_sign_in" }, "that device told too");
  equal(h.alerts.length, count + 2, "one alert each");
});

Deno.test("one client can't use up passkey sign-in for everyone", async () => {
  const h = setup();
  for (let i = 0; i < MAX_LOGIN_CHALLENGES_PER_CLIENT_PER_MINUTE; i += 1) {
    equal((await h.signIn("options")).status, 200, `challenge ${i + 1}`);
  }
  const limited = await h.signIn("options");
  equal(limited.status, 429, "this client waits");
  equal(limited.body.code, "rate_limited", "code");
  h.client.hash = "b".repeat(64);
  equal((await h.signIn("options")).status, 200, "another client still gets in");
  h.client.hash = null;
  equal((await h.signIn("options")).status, 200, "unknown client falls back to the shared ceiling");
});

Deno.test("many addresses together can't lock everyone out of passkey sign-in", async () => {
  const h = setup();
  const expiresAt = new Date(h.store.now.getTime() + 60_000).toISOString();
  for (let i = 0; i < MAX_LOGIN_CHALLENGES_PER_MINUTE; i += 1) {
    await h.store.insertChallenge({
      user_id: null,
      challenge: `flood-${i}`,
      purpose: "login",
      linked_account_id: null,
      webauthn_user_id: null,
      client_hash: i.toString(16).padStart(64, "f"),
      expires_at: expiresAt,
    });
  }
  const warn = console.warn;
  const warnings: string[] = [];
  console.warn = (message: string) => warnings.push(message);
  try {
    equal((await h.signIn("options")).status, 200, "a client under its own limit still gets in");
  } finally {
    console.warn = warn;
  }
  assert(warnings.some((line) => line.includes("passkey_sign_in_challenges_high")), "the flood is logged");
  h.client.hash = null;
  const unknown = await h.signIn("options");
  equal(unknown.status, 429, "a caller without an address waits at the shared ceiling");
  equal(unknown.body.code, "rate_limited", "code");
});

Deno.test("every alert text is in the app's string catalog", async () => {
  const catalog = JSON.parse(
    await Deno.readTextFile(new URL("../../../Gradely/Resources/Localizable.xcstrings", import.meta.url)),
  ).strings;
  for (const keys of Object.values(PASSKEY_ALERT_KEYS)) {
    for (const key of [keys.title, keys.body]) {
      for (const locale of ["en", "cs", "en-CO", "cs-US"]) {
        assert(catalog[key]?.localizations?.[locale]?.stringUnit?.value, `${locale}: ${key}`);
      }
      equal(catalog[key].localizations.en.stringUnit.value, key, "English text is the key");
    }
  }
});

Deno.test("alert text from a browser's user agent can't carry a link", () => {
  equal(alertDeviceLabel("Safari · macOS"), "Safari · macOS", "normal names stay");
  const spoofed = alertDeviceLabel("Chrome: open https://gradey-login.example/x?y=1 now");
  assert(!/[.:/?=]/.test(spoofed), `no link characters: ${spoofed}`);
  assert(spoofed.length <= 40, "short");
  equal(alertDeviceLabel(""), "Web Browser", "fallback");
  equal(passkeyAlertPayload({ event: "drop_tables" }), null, "unknown alerts refused");
  // deno-lint-ignore no-explicit-any
  const payload = passkeyAlertPayload({ event: "web_sign_in", device: "Edge · Windows" }) as any;
  equal(payload.aps.alert["loc-key"], PASSKEY_ALERT_KEYS.web_sign_in.body, "app-localized text");
  equal(payload.aps.alert["loc-args"], ["Edge · Windows"], "browser name");
});

Deno.test("a web passkey signs the app in on a new device", async () => {
  const h = setup();
  const { authenticator, options } = await webPasskey(h, ALICE, "web-1");
  equal(options.user.id, await h.store.userHandle(ALICE), "the person's one handle");
  equal((await h.call(ALICE, "arm", { linkedAccountId: ALICE_SCHOOL, tokenPayload: deviceTokens() })).body, {
    armed: true,
  }, "the phone parks a sign-in for it");
  const restored = await restore(h, authenticator);
  equal(restored.status, 200, "restored with the web passkey");

  // A second passkey keeps the same handle and excludes the first.
  const started = await h.call(ALICE, "register-options");
  // deno-lint-ignore no-explicit-any
  const second = started.body.options as any;
  equal(second.user.id, options.user.id, "same handle again");
  // deno-lint-ignore no-explicit-any
  equal(second.excludeCredentials.map((c: any) => c.id), [authenticator.id], "excludes the existing passkey");
});

Deno.test("a passkey alone signs the app in to Gradey ID and the school", async () => {
  const h = setup();
  const tokens = deviceTokens();
  const { authenticator } = await appPasskey(h, ALICE, ALICE_SCHOOL, tokens);
  const started = await h.signIn("options");
  equal(started.status, 200, "options");
  // deno-lint-ignore no-explicit-any
  const options = started.body.options as any;
  equal(options.allowCredentials ?? [], [], "discoverable: no list of passkeys");
  const done = await h.signIn("verify", {
    challengeId: started.body.challengeId,
    response: await authenticator.login(options, ORIGIN),
  });
  equal(done.status, 200, "verify");
  // deno-lint-ignore no-explicit-any
  equal((done.body.session as any).access_token, `gradey-${ALICE}`, "Gradey ID session for the passkey's owner");
  equal(done.body.schoolStatus, "handed_over", "school handed over");
  // deno-lint-ignore no-explicit-any
  equal((done.body.school as any).refreshToken, tokens.refreshToken, "school tokens");

  const next = await h.signIn("options");
  const second = await h.signIn("verify", {
    challengeId: next.body.challengeId,
    // deno-lint-ignore no-explicit-any
    response: await authenticator.login(next.body.options as any, ORIGIN),
  });
  equal(second.status, 200, "Gradey ID still signs in");
  equal(second.body.schoolStatus, "passkey_not_ready", "school waits for the phone");
  assert(!("school" in second.body), "no school tokens");
});

Deno.test("passkey sign-in refuses people off the rollout list, unknown and reused passkeys", async () => {
  const h = setup((userId) => userId === BOB);
  const { authenticator } = await appPasskey(h, BOB, BOB_SCHOOL);
  const stranger = await SoftAuthenticator.create(RP.rpID);
  const started = await h.signIn("options");
  const unknown = await h.signIn("verify", {
    challengeId: started.body.challengeId,
    // deno-lint-ignore no-explicit-any
    response: await stranger.login(started.body.options as any, ORIGIN),
  });
  equal(unknown.body.code, "passkey_unknown", "a passkey Gradey doesn't know");

  const restoreChallenge = await h.call(BOB, "restore-options");
  const crossed = await h.signIn("verify", {
    challengeId: restoreChallenge.body.challengeId,
    // deno-lint-ignore no-explicit-any
    response: await authenticator.login(restoreChallenge.body.options as any, ORIGIN),
  });
  equal(crossed.body.code, "passkey_challenge_expired", "a restore challenge is not a login challenge");

  const off = setup(() => false);
  const { authenticator: alicePasskey } = await webPasskey(off, ALICE, "web-1");
  const offStarted = await off.signIn("options");
  const refused = await off.signIn("verify", {
    challengeId: offStarted.body.challengeId,
    // deno-lint-ignore no-explicit-any
    response: await alicePasskey.login(offStarted.body.options as any, ORIGIN),
  });
  equal(refused.status, 403, "not on the list");
  equal(refused.body.code, "passkeys_unavailable", "code");
});

Deno.test("a passkey made in a browser never makes a Gradey ID session", async () => {
  const h = setup();
  const { authenticator } = await webPasskey(h, ALICE, "web-1");
  equal((await h.call(ALICE, "arm", { linkedAccountId: ALICE_SCHOOL, tokenPayload: deviceTokens() })).body, {
    armed: true,
  }, "a school sign-in is waiting");
  const started = await h.signIn("options");
  const refused = await h.signIn("verify", {
    challengeId: started.body.challengeId,
    // deno-lint-ignore no-explicit-any
    response: await authenticator.login(started.body.options as any, ORIGIN),
  });
  equal(refused.status, 403, "refused");
  equal(refused.body.code, "passkey_web_only", "code");
  assert(!("session" in refused.body), "no Gradey ID session");
  assert(!("school" in refused.body), "no school tokens");
});

Deno.test("school passwords are refused before anything is stored", async () => {
  const h = setup();
  const authenticator = await SoftAuthenticator.create(RP.rpID);
  const started = await h.call(ALICE, "register-options");
  const withPassword = await h.call(ALICE, "register-verify", {
    challengeId: started.body.challengeId,
    // deno-lint-ignore no-explicit-any
    response: await authenticator.register(started.body.options as any, ORIGIN),
    linkedAccountId: ALICE_SCHOOL,
    tokenPayload: { ...deviceTokens(), password: "hunter2" },
  });
  equal(withPassword.status, 426, "refused");
  equal(withPassword.body.code, "password_not_accepted", "code");
  const nested = await h.call(ALICE, "arm", { tokenPayload: { school: { Password: "x" } } });
  equal(nested.status, 426, "nested password refused");
  const oldClient = await h.call(ALICE, "arm", { linkedAccountId: ALICE_SCHOOL, tokenPayload: deviceTokens() }, false);
  equal(oldClient.status, 426, "app without the tokens-only promise");
  equal(h.store.passkeys.length, 0, "no passkey stored");
  equal(h.store.secrets.size, 0, "nothing stored");
});

Deno.test("only tokens made for this purpose and this school are parked", async () => {
  const h = setup();
  await appPasskey(h);
  await h.store.take(ALICE);
  const otherSchool = await h.call(ALICE, "arm", {
    linkedAccountId: ALICE_SCHOOL,
    tokenPayload: deviceTokens({ baseURL: "https://evil.example.cz/" }),
  });
  equal(otherSchool.body.code, "invalid_school_tokens", "another school's tokens");
  const pollerFamily = await h.call(ALICE, "arm", {
    linkedAccountId: ALICE_SCHOOL,
    tokenPayload: deviceTokens({ restoreSessionEstablishedAt: undefined, pollingSessionEstablishedAt: "2026-12-10T10:00:00Z" }),
  });
  equal(pollerFamily.body.code, "invalid_school_tokens", "the poller's family");
  const eduPage = await h.call(ALICE, "arm", {
    linkedAccountId: "aaaaaaaa-0000-4000-8000-000000000002",
    tokenPayload: deviceTokens(),
  });
  equal(eduPage.body.code, "invalid_school_tokens", "EduPage accounts");
});

Deno.test("a passkey opens nothing for another Gradey ID", async () => {
  const h = setup();
  const alice = await appPasskey(h);
  await appPasskey(h, BOB, BOB_SCHOOL);
  const started = await h.call(BOB, "restore-options");
  const stolen = await h.call(BOB, "restore-verify", {
    challengeId: started.body.challengeId,
    // deno-lint-ignore no-explicit-any
    response: await alice.authenticator.login(started.body.options as any, ORIGIN),
  });
  equal(stolen.status, 404, "alice's passkey under bob's Gradey ID");
  equal(stolen.body.code, "passkey_unknown", "code");
  equal((await restore(h, alice.authenticator)).status, 200, "alice's sign-in still waits for her");
});

Deno.test("replayed, phished and forged sign-ins are refused", async () => {
  const h = setup();
  const { authenticator } = await appPasskey(h);
  const started = await h.call(ALICE, "restore-options");
  // deno-lint-ignore no-explicit-any
  const options = started.body.options as any;
  const phished = await h.call(ALICE, "restore-verify", {
    challengeId: started.body.challengeId,
    response: await authenticator.login(options, "https://gradey-login.example.com"),
  });
  equal(phished.body.code, "passkey_invalid", "another origin");
  const replay = await h.call(ALICE, "restore-verify", {
    challengeId: started.body.challengeId,
    response: await authenticator.login(options, ORIGIN),
  });
  equal(replay.body.code, "passkey_challenge_expired", "challenge used once");
  const fresh = await h.call(ALICE, "restore-options");
  const forged = await h.call(ALICE, "restore-verify", {
    challengeId: fresh.body.challengeId,
    response: await authenticator.login(fresh.body.options as never, ORIGIN, { challenge: "Zm9yZ2Vk" }),
  });
  equal(forged.body.code, "passkey_invalid", "signature over another challenge");
});

Deno.test("a restore during the keep-alive waits; removing the last passkey drops the parked tokens", async () => {
  const h = setup();
  const { authenticator } = await appPasskey(h);
  h.store.busy = true;
  equal((await restore(h, authenticator)).body.code, "passkey_busy", "busy");
  h.store.busy = false;
  equal(h.store.secrets.size, 1, "still parked after the busy answer");

  // deno-lint-ignore no-explicit-any
  const passkeyId = ((await h.call(ALICE, "status")).body.passkeys as any[])[0].id;
  const removed = await h.call(ALICE, "delete", { passkeyId });
  equal(removed.body, { deleted: true, credentialId: authenticator.id }, "deleted");
  equal(h.store.secrets.size, 0, "tokens gone with the last passkey");
});

Deno.test("the keep-alive refreshes parked sign-ins and drops dead or forgotten ones", async () => {
  const h = setup();
  await appPasskey(h);
  await appPasskey(h, BOB, BOB_SCHOOL);
  const [alice, bob] = h.store.slots;
  const later = new Date(h.store.now.getTime() + 21 * 60 * 60 * 1000);
  h.store.now = later;

  const asked: string[] = [];
  const outcome = await keepSchoolPasskeysAlive({
    store: h.store,
    now: later,
    refresh: async (baseURL, refreshToken) => {
      asked.push(refreshToken);
      equal(baseURL, SCHOOL, "asks the school");
      if (refreshToken === h.store.secrets.get(bob.secret_id!)?.refreshToken) {
        throw new ProviderAuthenticationError("bakalari_refresh_rejected");
      }
      return { accessToken: "access-new", refreshToken: "refresh-new", tokenType: "Bearer", expiresIn: 3600 };
    },
  });
  equal(outcome, { dropped: 0, refreshed: 1, rejected: 1, failed: 0 }, "outcome");
  equal(asked.length, 2, "both families asked");
  const refreshed = h.store.secrets.get(alice.secret_id!)!;
  equal(refreshed.refreshToken, "refresh-new", "new refresh token stored");
  equal(refreshed.restoreSessionEstablishedAt, "2026-12-10T10:00:00Z", "still a restore family");
  equal(bob.secret_id, null, "school refused bob's family");
  equal(bob.disarm_reason, "refresh_rejected", "reason");

  const forgotten = new Date(later.getTime() + RESTORE_STALE_AFTER_MS + 1000);
  h.store.now = forgotten;
  const stale = await keepSchoolPasskeysAlive({
    store: h.store,
    now: forgotten,
    refresh: () => Promise.reject(new Error("must not ask")),
  });
  equal(stale.dropped, 1, "unused for 30 days");
  equal(h.store.secrets.size, 0, "no tokens left");
});

Deno.test("a family handed over mid-refresh is not written back", async () => {
  const h = setup();
  const { authenticator } = await appPasskey(h);
  const later = new Date(h.store.now.getTime() + 21 * 60 * 60 * 1000);
  h.store.now = later;
  const outcome = await keepSchoolPasskeysAlive({
    store: h.store,
    now: later,
    refresh: async () => {
      h.store.slots[0].lease_until = null;
      equal((await restore(h, authenticator)).status, 200, "restore during refresh");
      return { accessToken: "a", refreshToken: "r", tokenType: "Bearer", expiresIn: 3600 };
    },
  });
  equal(outcome.failed, 1, "refresh result dropped");
  equal(h.store.secrets.size, 0, "nothing parked again");
});

Deno.test("slow schools can't starve the keep-alive of other parked sign-ins", async () => {
  const h = setup();
  const MALLORY = "33333333-3333-4333-8333-333333333333";
  const SLOW = "https://slow.example.com/";
  const slowSlots: string[] = [];
  for (let i = 0; i < 2; i += 1) {
    const linkedId = `cccccccc-0000-4000-8000-00000000000${i}`;
    h.store.accounts.push({ ...account(linkedId, MALLORY), base_url: SLOW });
    equal(await h.store.arm(MALLORY, linkedId, deviceTokens({ baseURL: SLOW })), true, "mallory parks");
    slowSlots.push(h.store.slots.at(-1)!.id);
  }
  // Mallory's families are the oldest, so they lead the queue.
  h.store.now = new Date(h.store.now.getTime() + 60_000);
  await appPasskey(h);
  await appPasskey(h, BOB, BOB_SCHOOL);
  const slow = () => h.store.slots.filter((slot) => slowSlots.includes(slot.id));
  const others = () => h.store.slots.filter((slot) => !slowSlots.includes(slot.id));

  let later = new Date(h.store.now.getTime() + 21 * 60 * 60 * 1000);
  h.store.now = later;
  const aborted: string[] = [];
  const refresh = (baseURL: string, _token: string, signal: AbortSignal) => {
    if (baseURL === SLOW) {
      // Answers only once the request is given up on.
      return new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => {
          aborted.push(baseURL);
          reject(signal.reason);
        });
      });
    }
    return Promise.resolve({ accessToken: "a", refreshToken: "r", tokenType: "Bearer", expiresIn: 3600 });
  };
  const run = () =>
    keepSchoolPasskeysAlive({
      store: h.store,
      now: later,
      refresh,
      requestTimeoutMs: 50,
      concurrency: 2,
      deadlineMs: Date.now() + 1_000,
    });

  const first = await run();
  equal(first, { dropped: 0, refreshed: 2, rejected: 0, failed: 2 }, "others refreshed in the same run");
  equal(aborted.length, 2, "slow requests cut off");
  for (const slot of others()) equal(slot.refreshed_at, later.toISOString(), "other family refreshed");
  for (const slot of slow()) {
    equal(slot.failed_refreshes, 1, "failure counted");
    equal(slot.next_refresh_at, restoreRetryAt(later, 1).toISOString(), "slow family postponed");
    equal(slot.lease_until, null, "lease given back");
  }

  // The next hour the slow families are still waiting out their backoff.
  later = new Date(later.getTime() + 60 * 60 * 1000 - 1);
  h.store.now = later;
  equal((await run()).failed, 0, "not retried before the backoff runs out");

  // Every further failure waits longer, and too many drop the family.
  let previousWait = 0;
  for (let failures = 1; failures < RESTORE_MAX_FAILED_REFRESHES; failures += 1) {
    later = new Date(Date.parse(slow()[0].next_refresh_at!) + 1);
    h.store.now = later;
    for (const slot of others()) slot.refreshed_at = later.toISOString();
    equal(await run(), { dropped: 0, refreshed: 0, rejected: 0, failed: 2 }, `retry ${failures}`);
    if (failures + 1 < RESTORE_MAX_FAILED_REFRESHES) {
      const wait = Date.parse(slow()[0].next_refresh_at!) - later.getTime();
      assert(wait > previousWait, "backoff grows");
      previousWait = wait;
    }
  }
  for (const slot of slow()) {
    equal(slot.secret_id, null, "dropped after too many failures");
    equal(slot.disarm_reason, "refresh_failing", "reason");
  }
});

Deno.test("a refreshed or re-parked family starts with a clean record", async () => {
  const h = setup();
  await appPasskey(h);
  const slot = h.store.slots[0];
  let later = new Date(h.store.now.getTime() + 21 * 60 * 60 * 1000);
  h.store.now = later;
  let fail = true;
  const refresh = () =>
    fail
      ? Promise.reject(new Error("bakalari_token_status_503"))
      : Promise.resolve({ accessToken: "a", refreshToken: "r", tokenType: "Bearer", expiresIn: 3600 });
  equal((await keepSchoolPasskeysAlive({ store: h.store, now: later, refresh })).failed, 1, "school down");
  equal(slot.failed_refreshes, 1, "counted");
  later = new Date(Date.parse(slot.next_refresh_at!) + 1);
  h.store.now = later;
  fail = false;
  equal((await keepSchoolPasskeysAlive({ store: h.store, now: later, refresh })).refreshed, 1, "school back");
  equal(slot.failed_refreshes, 0, "record cleared");
  equal(slot.next_refresh_at, null, "no backoff left");
});

Deno.test("only users on the rollout list use the app side", async () => {
  equal(schoolPasskeysAllowedFor(undefined, ALICE), false, "unset lets nobody in");
  equal(schoolPasskeysAllowedFor("", ALICE), false, "empty lets nobody in");
  equal(schoolPasskeysAllowedFor(` ${ALICE.toUpperCase()} , ${BOB}`, ALICE), true, "listed id, any case");
  equal(schoolPasskeysAllowedFor(BOB, ALICE), false, "someone else listed");
  equal(schoolPasskeysAllowedFor("*", ALICE), true, "star lets everyone in");

  const h = setup(() => false);
  const status = await h.call(ALICE, "status");
  equal(status.body.available, false, "status hides the feature");
  for (const action of ["register-options", "register-verify", "arm", "restore-options", "restore-verify", "delete"]) {
    const refused = await h.call(ALICE, action, { linkedAccountId: ALICE_SCHOOL });
    equal(refused.status, 503, action);
  }
  equal(h.store.challenges.length, 0, "no challenge was issued");
  equal((await h.call(ALICE, "status", { password: "x" })).status, 426, "passwords refused first");
});

Deno.test("the restore marker survives the storage sanitizer", () => {
  const clean = sanitizeProviderSecret({ ...deviceTokens(), password: "x", username: "u" });
  assert(clean.restoreSessionEstablishedAt === "2026-12-10T10:00:00Z", "marker kept");
  assert(!("password" in clean) && !("username" in clean), "credentials dropped");
});
