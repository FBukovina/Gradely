import { SoftAuthenticator } from "../../../web/tests/helpers/softAuthenticator.ts";
import { ProviderAuthenticationError } from "./bakalari-provider-session.ts";
import { sanitizeProviderSecret } from "./provider-secret.ts";
import {
  handleSchoolPasskeyAction,
  schoolPasskeysAllowedFor,
  type LinkedAccountRow,
  type NewSchoolPasskey,
  type SchoolPasskeyChallengeRow,
  type SchoolPasskeyRow,
  type SchoolPasskeyStore,
  TOKENS_ONLY_HEADER,
  TOKENS_ONLY_VALUE,
} from "./school-passkeys.ts";
import {
  type KeepAliveStore,
  keepSchoolPasskeysAlive,
  RESTORE_STALE_AFTER_MS,
} from "./school-passkeys-keepalive.ts";

const RP = { rpID: "gradey.openside.tech", origins: ["https://gradey.openside.tech"] };
const ORIGIN = "https://gradey.openside.tech";
const SCHOOL = "https://bakalari.skola.example.cz/";
const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal(actual: unknown, expected: unknown, message: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

/** In-memory mirror of the tables and RPCs in 20261210180000_school_passkeys.sql. */
class MemoryStore implements SchoolPasskeyStore, KeepAliveStore {
  passkeys: (SchoolPasskeyRow & { refreshed_at: string | null; lease_until: string | null; checked_in_at: string })[] = [];
  challenges: (SchoolPasskeyChallengeRow & { expires_at: string; used_at: string | null })[] = [];
  secrets = new Map<string, Record<string, unknown>>();
  accounts: LinkedAccountRow[] = [];
  busy = false;
  now = new Date("2026-12-10T10:00:00Z");
  private seq = 0;

  private id() {
    this.seq += 1;
    return `00000000-0000-4000-8000-${String(this.seq).padStart(12, "0")}`;
  }

  async listPasskeys(userId: string) {
    return this.passkeys.filter((row) => row.user_id === userId);
  }
  async checkIn(userId: string, nowIso: string) {
    for (const row of this.passkeys) if (row.user_id === userId) row.checked_in_at = nowIso;
  }
  async linkedAccounts(userId: string) {
    return this.accounts.filter((account) => account.user_id === userId);
  }
  async insertChallenge(row: Omit<SchoolPasskeyChallengeRow, "id"> & { expires_at: string }) {
    const id = this.id();
    this.challenges.push({ ...row, id, used_at: null });
    return id;
  }
  async consumeChallenge(id: string, userId: string, purpose: string, nowIso: string) {
    const row = this.challenges.find((challenge) =>
      challenge.id === id && challenge.user_id === userId && challenge.purpose === purpose &&
      challenge.used_at == null && challenge.expires_at > nowIso
    );
    if (!row) return null;
    row.used_at = nowIso;
    return row;
  }
  async insertPasskey(passkey: NewSchoolPasskey) {
    if (this.passkeys.some((row) =>
      row.credential_id === passkey.credential_id || row.linked_account_id === passkey.linked_account_id
    )) return "exists" as const;
    const row = {
      ...passkey,
      id: this.id(),
      secret_id: null,
      armed_at: null,
      disarm_reason: null,
      created_at: this.now.toISOString(),
      last_used_at: null,
      refreshed_at: null,
      lease_until: null,
      checked_in_at: this.now.toISOString(),
    };
    this.passkeys.push(row);
    return row;
  }
  async recordUse(passkeyId: string, counter: number, backedUp: boolean, nowIso: string) {
    const row = this.passkeys.find((passkey) => passkey.id === passkeyId)!;
    Object.assign(row, { sign_count: counter, backed_up: backedUp, last_used_at: nowIso });
  }
  async arm(passkeyId: string, userId: string, payload: Record<string, unknown>) {
    const row = this.passkeys.find((passkey) => passkey.id === passkeyId && passkey.user_id === userId);
    if (!row || row.secret_id) return false;
    const secretId = this.id();
    // store_provider_secret runs everything through the sanitizer.
    this.secrets.set(secretId, sanitizeProviderSecret(payload));
    Object.assign(row, { secret_id: secretId, armed_at: this.now.toISOString(), refreshed_at: this.now.toISOString() });
    return true;
  }
  async take(passkeyId: string, userId: string) {
    const row = this.passkeys.find((passkey) => passkey.id === passkeyId && passkey.user_id === userId);
    if (!row?.secret_id) return null;
    if (this.busy) return "busy" as const;
    const payload = this.secrets.get(row.secret_id)!;
    this.secrets.delete(row.secret_id);
    Object.assign(row, { secret_id: null, armed_at: null, refreshed_at: null, disarm_reason: "restored" });
    return payload;
  }
  async deletePasskey(passkeyId: string, userId: string) {
    const index = this.passkeys.findIndex((passkey) => passkey.id === passkeyId && passkey.user_id === userId);
    if (index < 0) return null;
    const [row] = this.passkeys.splice(index, 1);
    if (row.secret_id) this.secrets.delete(row.secret_id);
    return row;
  }

  // Keep-alive side
  async dropStale(beforeIso: string) {
    let dropped = 0;
    for (const row of this.passkeys) {
      if (row.secret_id && row.checked_in_at < beforeIso) {
        this.secrets.delete(row.secret_id);
        Object.assign(row, { secret_id: null, disarm_reason: "stale" });
        dropped += 1;
      }
    }
    return dropped;
  }
  async lease(limit: number, refreshedBeforeIso: string, leaseUntilIso: string) {
    return this.passkeys
      .filter((row) =>
        row.secret_id && (row.lease_until == null || row.lease_until < this.now.toISOString()) &&
        (row.refreshed_at == null || row.refreshed_at < refreshedBeforeIso)
      )
      .slice(0, limit)
      .map((row) => {
        row.lease_until = leaseUntilIso;
        return { passkey_id: row.id, user_id: row.user_id, secret_id: row.secret_id! };
      });
  }
  async readSecret(secretId: string) {
    return this.secrets.get(secretId) ?? null;
  }
  async finish(passkeyId: string, secretId: string, payload: Record<string, unknown>) {
    const row = this.passkeys.find((passkey) => passkey.id === passkeyId);
    if (!row || row.secret_id !== secretId || row.lease_until == null) return false;
    this.secrets.set(secretId, sanitizeProviderSecret(payload));
    Object.assign(row, { refreshed_at: this.now.toISOString(), lease_until: null });
    return true;
  }
  async disarm(passkeyId: string, secretId: string, reason: string) {
    const row = this.passkeys.find((passkey) => passkey.id === passkeyId && passkey.secret_id === secretId);
    if (!row) return false;
    this.secrets.delete(secretId);
    Object.assign(row, { secret_id: null, lease_until: null, disarm_reason: reason });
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

function setup() {
  const store = new MemoryStore();
  store.accounts.push(account("aaaaaaaa-0000-4000-8000-000000000001", ALICE));
  store.accounts.push(account("aaaaaaaa-0000-4000-8000-000000000002", ALICE, "eduPage"));
  store.accounts.push(account("bbbbbbbb-0000-4000-8000-000000000001", BOB));
  const call = (userId: string, action: string, body: Record<string, unknown> = {}, tokensOnly = true) =>
    handleSchoolPasskeyAction(
      {
        store,
        rp: RP,
        userId,
        allowed: true,
        now: store.now,
        headers: new Headers(tokensOnly ? { [TOKENS_ONLY_HEADER]: TOKENS_ONLY_VALUE } : {}),
      },
      action,
      { action, ...body },
    );
  return { store, call };
}

// deno-lint-ignore no-explicit-any
async function createPasskey(call: ReturnType<typeof setup>["call"], userId = ALICE, accountId = "aaaaaaaa-0000-4000-8000-000000000001", tokens: any = deviceTokens()) {
  const authenticator = await SoftAuthenticator.create(RP.rpID);
  const started = await call(userId, "register-options", { linkedAccountId: accountId });
  equal(started.status, 200, "register-options");
  // deno-lint-ignore no-explicit-any
  const options = started.body.options as any;
  const result = await call(userId, "register-verify", {
    challengeId: started.body.challengeId,
    response: await authenticator.register(options, ORIGIN),
    tokenPayload: tokens,
  });
  return { authenticator, result, options };
}

async function restore(call: ReturnType<typeof setup>["call"], authenticator: SoftAuthenticator, userId = ALICE) {
  const started = await call(userId, "restore-options");
  if (started.status !== 200) return started;
  // deno-lint-ignore no-explicit-any
  const options = started.body.options as any;
  return await call(userId, "restore-verify", {
    challengeId: started.body.challengeId,
    response: await authenticator.login(options, ORIGIN),
  });
}

Deno.test("a passkey hands the parked school sign-in to a new device once", async () => {
  const { store, call } = setup();
  const tokens = deviceTokens();
  const { authenticator, result, options } = await createPasskey(call, ALICE, undefined, tokens);
  equal(result.status, 200, "register-verify");
  equal(options.user.name, "Filip Bukovina · Gradey", "passkey name");
  equal(options.authenticatorSelection.residentKey, "required", "discoverable");

  const status = await call(ALICE, "status");
  // deno-lint-ignore no-explicit-any
  const passkeys = status.body.passkeys as any[];
  equal(passkeys.length, 1, "one passkey");
  equal(passkeys[0].ready, true, "ready after creation");
  equal(passkeys[0].schoolName, "SPŠ Kladno", "school name");

  const started = await call(ALICE, "restore-options");
  // deno-lint-ignore no-explicit-any
  equal((started.body.options as any).allowCredentials.map((c: any) => c.id), [authenticator.id], "only this user's passkey is offered");

  const restored = await call(ALICE, "restore-verify", {
    challengeId: started.body.challengeId,
    // deno-lint-ignore no-explicit-any
    response: await authenticator.login(started.body.options as any, ORIGIN),
  });
  equal(restored.status, 200, "restore-verify");
  // deno-lint-ignore no-explicit-any
  const school = restored.body.school as any;
  equal(school.accessToken, tokens.accessToken, "access token handed over");
  equal(school.refreshToken, tokens.refreshToken, "refresh token handed over");
  equal(school.baseURL, SCHOOL, "school URL");
  // deno-lint-ignore no-explicit-any
  equal((restored.body.linkedAccount as any).id, "aaaaaaaa-0000-4000-8000-000000000001", "linked account");
  equal(store.secrets.size, 0, "the server forgot the handed-over tokens");

  const again = await restore(call, authenticator);
  equal(again.status, 404, "nothing parked any more");
  equal(again.body.code, "no_ready_passkey", "code");
});

Deno.test("a device with the password parks a new sign-in after a restore", async () => {
  const { call } = setup();
  const { authenticator } = await createPasskey(call);
  equal((await restore(call, authenticator)).status, 200, "first restore");
  // deno-lint-ignore no-explicit-any
  const passkeyId = ((await call(ALICE, "status")).body.passkeys as any[])[0].id;

  const rearmed = await call(ALICE, "rearm", { passkeyId, tokenPayload: deviceTokens() });
  equal(rearmed.body, { armed: true }, "rearmed");
  const twice = await call(ALICE, "rearm", { passkeyId, tokenPayload: deviceTokens() });
  equal(twice.body, { armed: false, reason: "already_ready" }, "second device does not replace it");
  equal((await restore(call, authenticator)).status, 200, "second restore");
});

Deno.test("school passwords are refused before anything is stored", async () => {
  const { store, call } = setup();
  const authenticator = await SoftAuthenticator.create(RP.rpID);
  const started = await call(ALICE, "register-options", { linkedAccountId: "aaaaaaaa-0000-4000-8000-000000000001" });
  const withPassword = await call(ALICE, "register-verify", {
    challengeId: started.body.challengeId,
    // deno-lint-ignore no-explicit-any
    response: await authenticator.register(started.body.options as any, ORIGIN),
    tokenPayload: deviceTokens({ password: "tajne-heslo" }),
  });
  equal(withPassword.status, 426, "password in the token payload");
  equal(withPassword.body.code, "password_not_accepted", "code");
  equal((await call(ALICE, "status", { credentials: { passwd: "x" } })).status, 426, "password anywhere");
  equal(store.passkeys.length, 0, "nothing stored");
  equal(store.secrets.size, 0, "no secret stored");

  const oldClient = await call(ALICE, "register-verify", { challengeId: started.body.challengeId }, false);
  equal(oldClient.body.code, "update_required", "clients must promise tokens only");
});

Deno.test("only tokens made for this purpose and this school are parked", async () => {
  const { store, call } = setup();
  const wrongSchool = await createPasskey(call, ALICE, undefined, deviceTokens({ baseURL: "https://jina.skola.example.cz/" }));
  equal(wrongSchool.result.body.code, "invalid_school_tokens", "another school's tokens");
  const pollerTokens = deviceTokens({ restoreSessionEstablishedAt: undefined, pollingSessionEstablishedAt: "2026-12-10T10:00:00Z" });
  equal((await createPasskey(call, ALICE, undefined, pollerTokens)).result.body.code, "invalid_school_tokens", "poller tokens");
  equal(store.passkeys.length, 0, "nothing stored");

  const edu = await call(ALICE, "register-options", { linkedAccountId: "aaaaaaaa-0000-4000-8000-000000000002" });
  equal(edu.body.code, "unsupported_school", "EduPage");
  const foreign = await call(ALICE, "register-options", { linkedAccountId: "bbbbbbbb-0000-4000-8000-000000000001" });
  equal(foreign.body.code, "school_account_unknown", "someone else's school account");
});

Deno.test("a passkey opens nothing for another Gradey ID", async () => {
  const { call } = setup();
  const alice = await createPasskey(call);
  const bob = await createPasskey(call, BOB, "bbbbbbbb-0000-4000-8000-000000000001");
  equal(bob.result.status, 200, "bob has his own passkey");

  const started = await call(BOB, "restore-options");
  const stolen = await call(BOB, "restore-verify", {
    challengeId: started.body.challengeId,
    // deno-lint-ignore no-explicit-any
    response: await alice.authenticator.login(started.body.options as any, ORIGIN),
  });
  equal(stolen.status, 404, "alice's passkey under bob's Gradey ID");
  equal(stolen.body.code, "passkey_unknown", "code");
  equal((await restore(call, alice.authenticator)).status, 200, "alice's sign-in is still parked");
});

Deno.test("replayed, phished and forged sign-ins are refused", async () => {
  const { call } = setup();
  const { authenticator } = await createPasskey(call);
  const started = await call(ALICE, "restore-options");
  // deno-lint-ignore no-explicit-any
  const options = started.body.options as any;

  const phished = await call(ALICE, "restore-verify", {
    challengeId: started.body.challengeId,
    response: await authenticator.login(options, "https://gradey-login.example.com"),
  });
  equal(phished.body.code, "passkey_invalid", "another origin");
  const replay = await call(ALICE, "restore-verify", {
    challengeId: started.body.challengeId,
    response: await authenticator.login(options, ORIGIN),
  });
  equal(replay.body.code, "passkey_challenge_expired", "challenge used once");

  const fresh = await call(ALICE, "restore-options");
  const forged = await call(ALICE, "restore-verify", {
    challengeId: fresh.body.challengeId,
    response: await authenticator.login(fresh.body.options as never, ORIGIN, { challenge: "Zm9yZ2Vk" }),
  });
  equal(forged.body.code, "passkey_invalid", "signature over another challenge");
});

Deno.test("a restore during the keep-alive waits, and removing the passkey forgets the tokens", async () => {
  const { store, call } = setup();
  const { authenticator } = await createPasskey(call);
  store.busy = true;
  const busy = await restore(call, authenticator);
  equal(busy.body.code, "passkey_busy", "busy");
  store.busy = false;
  equal(store.secrets.size, 1, "still parked after the busy answer");

  // deno-lint-ignore no-explicit-any
  const passkeyId = ((await call(ALICE, "status")).body.passkeys as any[])[0].id;
  const removed = await call(ALICE, "delete", { passkeyId });
  equal(removed.body, { deleted: true, credentialId: authenticator.id }, "deleted");
  equal(store.secrets.size, 0, "tokens gone with it");
  // deno-lint-ignore no-explicit-any
  equal(((await call(ALICE, "status")).body.passkeys as any[]).length, 0, "no passkeys");
});

Deno.test("the keep-alive refreshes parked sign-ins and drops dead or forgotten ones", async () => {
  const { store, call } = setup();
  await createPasskey(call);
  await createPasskey(call, BOB, "bbbbbbbb-0000-4000-8000-000000000001");
  const [alice, bob] = store.passkeys;
  const later = new Date(store.now.getTime() + 21 * 60 * 60 * 1000);
  store.now = later;

  const asked: string[] = [];
  const outcome = await keepSchoolPasskeysAlive({
    store,
    now: later,
    refresh: async (baseURL, refreshToken) => {
      asked.push(refreshToken);
      equal(baseURL, SCHOOL, "asks the school");
      if (refreshToken === store.secrets.get(bob.secret_id!)?.refreshToken) {
        throw new ProviderAuthenticationError("bakalari_refresh_rejected");
      }
      return { accessToken: "access-new", refreshToken: "refresh-new", tokenType: "Bearer", expiresIn: 3600 };
    },
  });
  equal(outcome, { dropped: 0, refreshed: 1, rejected: 1, failed: 0 }, "outcome");
  equal(asked.length, 2, "both families asked");
  const refreshed = store.secrets.get(alice.secret_id!)!;
  equal(refreshed.refreshToken, "refresh-new", "new refresh token stored");
  equal(refreshed.restoreSessionEstablishedAt, "2026-12-10T10:00:00Z", "still a restore family");
  equal(bob.secret_id, null, "school refused bob's family");
  equal(bob.disarm_reason, "refresh_rejected", "reason");

  const quiet = await keepSchoolPasskeysAlive({
    store,
    now: later,
    refresh: () => Promise.reject(new Error("not due")),
  });
  equal(quiet, { dropped: 0, refreshed: 0, rejected: 0, failed: 0 }, "nothing due right after a refresh");

  const forgotten = new Date(later.getTime() + RESTORE_STALE_AFTER_MS + 1000);
  store.now = forgotten;
  const stale = await keepSchoolPasskeysAlive({
    store,
    now: forgotten,
    refresh: () => Promise.reject(new Error("must not ask")),
  });
  equal(stale.dropped, 1, "unused for 180 days");
  equal(store.secrets.size, 0, "no tokens left");
});

Deno.test("a family handed over mid-refresh is not written back", async () => {
  const { store, call } = setup();
  const { authenticator } = await createPasskey(call);
  const later = new Date(store.now.getTime() + 21 * 60 * 60 * 1000);
  store.now = later;
  const outcome = await keepSchoolPasskeysAlive({
    store,
    now: later,
    refresh: async () => {
      // The new device takes the family while the school answers.
      store.passkeys[0].lease_until = null;
      equal((await restore(call, authenticator)).status, 200, "restore during refresh");
      return { accessToken: "a", refreshToken: "r", tokenType: "Bearer", expiresIn: 3600 };
    },
  });
  equal(outcome.failed, 1, "refresh result dropped");
  equal(store.secrets.size, 0, "nothing parked again");
});

Deno.test("only users on the rollout list see or use school passkeys", async () => {
  equal(schoolPasskeysAllowedFor(undefined, ALICE), false, "unset lets nobody in");
  equal(schoolPasskeysAllowedFor("", ALICE), false, "empty lets nobody in");
  equal(schoolPasskeysAllowedFor(` ${ALICE.toUpperCase()} , ${BOB}`, ALICE), true, "listed id, any case");
  equal(schoolPasskeysAllowedFor(BOB, ALICE), false, "someone else listed");
  equal(schoolPasskeysAllowedFor("*", ALICE), true, "star lets everyone in");

  const store = new MemoryStore();
  store.accounts.push(account("aaaaaaaa-0000-4000-8000-000000000001", ALICE));
  const outsider = (action: string, body: Record<string, unknown> = {}) =>
    handleSchoolPasskeyAction(
      {
        store,
        rp: RP,
        userId: ALICE,
        allowed: false,
        now: store.now,
        headers: new Headers({ [TOKENS_ONLY_HEADER]: TOKENS_ONLY_VALUE }),
      },
      action,
      { action, ...body },
    );
  const status = await outsider("status");
  equal(status.status, 200, "status answers");
  equal(status.body.available, false, "status hides the feature");
  for (const action of ["register-options", "register-verify", "rearm", "restore-options", "restore-verify", "delete"]) {
    const refused = await outsider(action, { linkedAccountId: "aaaaaaaa-0000-4000-8000-000000000001" });
    equal(refused.status, 503, action);
    equal(refused.body.code, "passkeys_unavailable", action);
  }
  equal(store.challenges.length, 0, "no challenge was issued");
  // Passwords are still refused first, gate or no gate.
  equal((await outsider("status", { password: "x" })).status, 426, "password refused");
});

Deno.test("the restore marker survives the storage sanitizer", () => {
  const clean = sanitizeProviderSecret({ ...deviceTokens(), password: "x", username: "u" });
  assert(clean.restoreSessionEstablishedAt === "2026-12-10T10:00:00Z", "marker kept");
  assert(!("password" in clean) && !("username" in clean), "credentials dropped");
});
