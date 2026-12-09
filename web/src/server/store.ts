import { DatabaseSync } from "node:sqlite";
import { randomInt, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type {
  GradeyAccountHubResponse,
  GradeyAccountProfile,
  GradeyLinkedAccount,
  GradeyNotificationPreferences,
  LinkedWebDevice,
  MobileChallengePreview,
  PairingChallengeStatus,
  SchoolProvider,
  WebSessionSummary,
} from "../shared/types.ts";
import {
  decryptProviderSecret,
  encryptProviderSecret,
  generateOpaqueToken,
  safeCompareHex,
  safeCompareTokenToHash,
  sanitizeProviderSecret,
  sha256Hex,
} from "./security.ts";

export const QR_CHALLENGE_TTL_MS = 60_000;
export const MAX_QR_FAILED_ATTEMPTS = 5;
// Time the approver has to type the confirmation code into the browser.
export const CONFIRM_CODE_TTL_MS = 5 * 60 * 1000;
export const MAX_CONFIRM_CODE_ATTEMPTS = 5;

export function generateConfirmCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function confirmCodeHash(challengeId: string, code: string): string {
  return sha256Hex(`${challengeId}:${code}`);
}

/** The six digits of a typed confirmation code, or "" when it is not one. */
export function normalizeConfirmCode(raw: unknown): string {
  const digits = typeof raw === "string" ? raw.replace(/\D/g, "") : "";
  return digits.length === 6 ? digits : "";
}
export const WEB_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days max
export const WEB_SESSION_IDLE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days idle
export const WEB_SESSION_ROTATION_INTERVAL_MS = 15 * 60 * 1000; // Rotate cookie every 15m
export const ROTATED_TOKEN_GRACE_MS = 30_000; // 30s overlap for parallel browser tab fetches

export interface PairingChallengeRecord {
  id: string;
  qrSecretHash: string;
  browserBindingHash: string;
  userAgentFamily: string;
  browserName: string;
  osName: string;
  deviceLabel: string;
  ipHash: string | null;
  status: PairingChallengeStatus;
  scannerUserId: string | null;
  webSessionId: string | null;
  failedAttempts: number;
  createdAt: string;
  scannedAt: string | null;
  approvedAt: string | null;
  claimedAt: string | null;
  expiresAt: string;
  /** The browser has to send the code shown in the app to claim the session. */
  requiresCode?: boolean;
}

export interface StoredWebSession {
  id: string;
  userId: string;
  linkedAccountId: string | null;
  provider: SchoolProvider;
  providerUserId: string | null;
  baseURL: string;
  studentName: string;
  className: string | null;
  schoolName: string | null;
  sessionTokenHash: string;
  previousSessionTokenHash: string | null;
  previousTokenGraceUntil: string | null;
  csrfTokenHash: string;
  userAgentFamily: string;
  browserName: string;
  osName: string;
  deviceLabel: string;
  createdAt: string;
  lastActiveAt: string;
  rotatedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
  /**
   * Set by the gateway store: the gateway's signed proof of this session,
   * sent back on every later gateway call so the gateway never has to trust
   * a user or session id from this server.
   */
  gatewayAssertion?: string;
}

/**
 * Whose sessions a call manages: a signed-in browser session, or the app with
 * its Gradey ID token. The gateway store forwards that proof; the stores that
 * talk to the database directly only read `userId`.
 */
export interface SessionOwner {
  userId: string;
  session?: StoredWebSession;
  mobileAccessToken?: string;
}

export function sessionOwner(session: StoredWebSession): SessionOwner {
  return { userId: session.userId, session };
}

export interface ClaimedWebSessionResult {
  sessionToken: string;
  csrfToken: string;
  session: WebSessionSummary;
}

export interface AuthenticatedWebSessionResult {
  record: StoredWebSession;
  rotatedSessionToken?: string;
  rotatedCsrfToken?: string;
}

export interface ApproveChallengeInput {
  challengeId: string;
  qrSecret: string;
  userId: string;
  linkedAccountId?: string | null;
  provider: SchoolProvider;
  providerUserId?: string | null;
  baseURL: string;
  studentName: string;
  className?: string | null;
  schoolName?: string | null;
  tokenPayload: Record<string, unknown>;
  /** The approving app can show a confirmation code and asked for one. */
  requireConfirmCode?: boolean;
}

export interface ApprovedWebDevice extends LinkedWebDevice {
  confirmationCode?: string;
  confirmationExpiresAt?: string;
}

export class PairingStoreError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: string,
  ) {
    super(message);
  }
}

// MARK: - Real-time Event Bus (SSE Push)

export type ChallengeEventPayload = {
  challengeId: string;
  status: PairingChallengeStatus;
  expiresAt: string;
  requiresCode?: boolean;
};

export type SessionEventPayload = {
  sessionId: string;
  type: "revoked";
  reason: string;
};

export class PairingEventBus {
  private readonly challengeListeners = new Map<string, Set<(ev: ChallengeEventPayload) => void>>();
  private readonly sessionListeners = new Map<string, Set<(ev: SessionEventPayload) => void>>();

  subscribeChallenge(
    challengeId: string,
    listener: (ev: ChallengeEventPayload) => void,
  ): () => void {
    const set = this.challengeListeners.get(challengeId) ?? new Set();
    set.add(listener);
    this.challengeListeners.set(challengeId, set);
    return () => {
      const current = this.challengeListeners.get(challengeId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.challengeListeners.delete(challengeId);
    };
  }

  emitChallenge(event: ChallengeEventPayload): void {
    const set = this.challengeListeners.get(event.challengeId);
    if (!set) return;
    for (const listener of set) {
      listener(event);
    }
  }

  subscribeSession(
    sessionId: string,
    listener: (ev: SessionEventPayload) => void,
  ): () => void {
    const set = this.sessionListeners.get(sessionId) ?? new Set();
    set.add(listener);
    this.sessionListeners.set(sessionId, set);
    return () => {
      const current = this.sessionListeners.get(sessionId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.sessionListeners.delete(sessionId);
    };
  }

  emitSession(event: SessionEventPayload): void {
    const set = this.sessionListeners.get(event.sessionId);
    if (!set) return;
    for (const listener of set) {
      listener(event);
    }
  }
}

export interface WebDeviceStore {
  readonly events: PairingEventBus;
  readonly isDistributed?: boolean;
  /**
   * Whether the session still exists and is not revoked or expired, looked up
   * by id. Unlike `authenticateWebSession` it presents no token, so it is safe
   * to call from a long-lived stream whose cookie has since been rotated.
   */
  isSessionActive?(sessionId: string): Promise<boolean>;
  createChallenge(params: {
    qrSecretHash: string;
    browserBindingHash: string;
    userAgentFamily: string;
    browserName: string;
    osName: string;
    deviceLabel: string;
    ipHash: string | null;
    now?: Date;
  }): Promise<PairingChallengeRecord>;
  getChallengeForBrowser(
    challengeId: string,
    browserSecret: string | undefined,
    now?: Date,
  ): Promise<PairingChallengeRecord>;
  inspectChallengeFromMobile(params: {
    challengeId: string;
    qrSecret: string;
    userId: string;
    now?: Date;
  }): Promise<MobileChallengePreview>;
  rejectChallengeFromMobile(params: {
    challengeId: string;
    qrSecret: string;
    userId: string;
    now?: Date;
  }): Promise<void>;
  approveChallengeFromMobile(
    input: ApproveChallengeInput,
    now?: Date,
  ): Promise<ApprovedWebDevice>;
  claimChallengeForBrowser(params: {
    challengeId: string;
    browserSecret: string | undefined;
    userAgentFamily: string;
    confirmCode?: string;
    now?: Date;
  }): Promise<ClaimedWebSessionResult>;
  authenticateWebSession(params: {
    sessionToken: string | undefined;
    userAgentFamily: string;
    allowRotation?: boolean;
    now?: Date;
  }): Promise<AuthenticatedWebSessionResult | null>;
  readSessionProviderSecret(session: StoredWebSession): Promise<Record<string, unknown> | null>;
  updateSessionProviderSecret(
    session: StoredWebSession,
    payload: Record<string, unknown>,
  ): Promise<void>;
  touchSessionActivity(session: StoredWebSession, now?: Date): Promise<void>;
  listDevicesForUser(owner: SessionOwner, now?: Date): Promise<LinkedWebDevice[]>;
  revokeSessionByBrowser(session: StoredWebSession, reason?: string, now?: Date): Promise<void>;
  revokeSessionForUser(
    owner: SessionOwner,
    sessionId: string,
    reason?: string,
    now?: Date,
  ): Promise<boolean>;
  revokeAllSessionsForUser(owner: SessionOwner, reason?: string, now?: Date): Promise<number>;
  getAccountHub?(session: StoredWebSession, now?: Date): Promise<GradeyAccountHubResponse>;
  updateProfileName?(session: StoredWebSession, fullName: string): Promise<GradeyAccountProfile>;
  updateNotificationPreferences?(
    session: StoredWebSession,
    preferences: Partial<GradeyNotificationPreferences>,
  ): Promise<GradeyNotificationPreferences>;
  updateLinkedAccountNotifications?(
    session: StoredWebSession,
    accountId: string,
    notificationsEnabled: boolean,
  ): Promise<GradeyLinkedAccount>;
  exportUserData?(session: StoredWebSession): Promise<Record<string, unknown>>;
}

export function toWebSessionSummary(s: StoredWebSession): WebSessionSummary {
  return {
    id: s.id,
    provider: s.provider,
    studentName: s.studentName,
    className: s.className,
    schoolName: s.schoolName,
    baseURL: s.baseURL,
    browserName: s.browserName,
    osName: s.osName,
    deviceLabel: s.deviceLabel,
    firstLoginAt: s.createdAt,
    lastActiveAt: s.lastActiveAt,
    expiresAt: s.expiresAt,
  };
}

export function toLinkedWebDevice(s: StoredWebSession): LinkedWebDevice {
  return {
    id: s.id,
    provider: s.provider,
    studentName: s.studentName,
    className: s.className,
    schoolName: s.schoolName,
    browserName: s.browserName,
    osName: s.osName,
    deviceLabel: s.deviceLabel,
    firstLoginAt: s.createdAt,
    lastActiveAt: s.lastActiveAt,
    expiresAt: s.expiresAt,
  };
}

function userAgentOsCompatible(storedFamily: string, currentFamily: string): boolean {
  const storedOs = storedFamily.split(":")[1] ?? "";
  const currentOs = currentFamily.split(":")[1] ?? "";
  if (!storedOs || !currentOs || storedOs === "desktop" || currentOs === "desktop") return true;
  return storedOs === currentOs;
}

// MARK: - SQLite + AES-256-GCM Persistent Store (Self-hosted / Local / Test)

export class SqliteWebDeviceStore implements WebDeviceStore {
  public readonly events = new PairingEventBus();
  private readonly db: DatabaseSync;

  constructor(
    dbPath: string,
    private readonly providerSecretKey: string,
  ) {
    if (!providerSecretKey || providerSecretKey.length < 32) {
      throw new Error("PROVIDER_SECRET_KEY must be at least 32 characters");
    }
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS encrypted_secrets (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        ciphertext BLOB NOT NULL,
        created_at TEXT NOT NULL,
        rotated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS web_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        linked_account_id TEXT,
        provider TEXT NOT NULL,
        provider_user_id TEXT,
        base_url TEXT NOT NULL,
        student_name TEXT NOT NULL,
        class_name TEXT,
        school_name TEXT,
        secret_id TEXT REFERENCES encrypted_secrets(id) ON DELETE SET NULL,
        session_token_hash TEXT NOT NULL UNIQUE,
        previous_session_token_hash TEXT,
        previous_token_grace_until TEXT,
        csrf_token_hash TEXT NOT NULL,
        user_agent_family TEXT NOT NULL,
        browser_name TEXT NOT NULL,
        os_name TEXT NOT NULL,
        device_label TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_active_at TEXT NOT NULL,
        rotated_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        revoke_reason TEXT
      );

      CREATE TABLE IF NOT EXISTS web_pairing_challenges (
        id TEXT PRIMARY KEY,
        qr_secret_hash TEXT NOT NULL UNIQUE,
        browser_binding_hash TEXT NOT NULL,
        user_agent_family TEXT NOT NULL,
        browser_name TEXT NOT NULL,
        os_name TEXT NOT NULL,
        device_label TEXT NOT NULL,
        ip_hash TEXT,
        status TEXT NOT NULL,
        scanner_user_id TEXT,
        web_session_id TEXT REFERENCES web_sessions(id) ON DELETE SET NULL,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        scanned_at TEXT,
        approved_at TEXT,
        claimed_at TEXT,
        expires_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        event_name TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS local_profiles (
        user_id TEXT PRIMARY KEY,
        email TEXT,
        full_name TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS local_notification_preferences (
        user_id TEXT PRIMARY KEY,
        new_marks_enabled INTEGER NOT NULL DEFAULT 1,
        lock_screen_detail TEXT NOT NULL DEFAULT 'mark_and_subject',
        quiet_hours_enabled INTEGER NOT NULL DEFAULT 0,
        quiet_hours_start_minute INTEGER NOT NULL DEFAULT 1320,
        quiet_hours_end_minute INTEGER NOT NULL DEFAULT 360,
        quiet_hours_time_zone TEXT NOT NULL DEFAULT 'Europe/Prague',
        updated_at TEXT NOT NULL
      );
    `);
    // Databases created before the confirmation code lack these columns.
    for (const column of [
      "confirm_code_hash TEXT",
      "confirm_failed_attempts INTEGER NOT NULL DEFAULT 0",
    ]) {
      try {
        this.db.exec(`ALTER TABLE web_pairing_challenges ADD COLUMN ${column}`);
      } catch {
        // Already there.
      }
    }
  }

  private mapChallenge(row: Record<string, any>): PairingChallengeRecord {
    return {
      id: String(row.id),
      qrSecretHash: String(row.qr_secret_hash),
      browserBindingHash: String(row.browser_binding_hash),
      userAgentFamily: String(row.user_agent_family),
      browserName: String(row.browser_name),
      osName: String(row.os_name),
      deviceLabel: String(row.device_label),
      ipHash: row.ip_hash ? String(row.ip_hash) : null,
      status: row.status as PairingChallengeStatus,
      scannerUserId: row.scanner_user_id ? String(row.scanner_user_id) : null,
      webSessionId: row.web_session_id ? String(row.web_session_id) : null,
      failedAttempts: Number(row.failed_attempts ?? 0),
      createdAt: String(row.created_at),
      scannedAt: row.scanned_at ? String(row.scanned_at) : null,
      approvedAt: row.approved_at ? String(row.approved_at) : null,
      claimedAt: row.claimed_at ? String(row.claimed_at) : null,
      expiresAt: String(row.expires_at),
      requiresCode: Boolean(row.confirm_code_hash),
    };
  }

  private mapSession(row: Record<string, any>): StoredWebSession {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      linkedAccountId: row.linked_account_id ? String(row.linked_account_id) : null,
      provider: row.provider as SchoolProvider,
      providerUserId: row.provider_user_id ? String(row.provider_user_id) : null,
      baseURL: String(row.base_url),
      studentName: String(row.student_name),
      className: row.class_name ? String(row.class_name) : null,
      schoolName: row.school_name ? String(row.school_name) : null,
      sessionTokenHash: String(row.session_token_hash),
      previousSessionTokenHash: row.previous_session_token_hash
        ? String(row.previous_session_token_hash)
        : null,
      previousTokenGraceUntil: row.previous_token_grace_until
        ? String(row.previous_token_grace_until)
        : null,
      csrfTokenHash: String(row.csrf_token_hash),
      userAgentFamily: String(row.user_agent_family),
      browserName: String(row.browser_name),
      osName: String(row.os_name),
      deviceLabel: String(row.device_label),
      createdAt: String(row.created_at),
      lastActiveAt: String(row.last_active_at),
      rotatedAt: String(row.rotated_at),
      expiresAt: String(row.expires_at),
      revokedAt: row.revoked_at ? String(row.revoked_at) : null,
      revokeReason: row.revoke_reason ? String(row.revoke_reason) : null,
    };
  }

  async createChallenge(params: {
    qrSecretHash: string;
    browserBindingHash: string;
    userAgentFamily: string;
    browserName: string;
    osName: string;
    deviceLabel: string;
    ipHash: string | null;
    now?: Date;
  }): Promise<PairingChallengeRecord> {
    const now = params.now ?? new Date();
    const id = randomUUID();
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + QR_CHALLENGE_TTL_MS).toISOString();

    this.db
      .prepare(
        `INSERT INTO web_pairing_challenges (
          id, qr_secret_hash, browser_binding_hash, user_agent_family,
          browser_name, os_name, device_label, ip_hash, status,
          failed_attempts, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
      )
      .run(
        id,
        params.qrSecretHash,
        params.browserBindingHash,
        params.userAgentFamily,
        params.browserName,
        params.osName,
        params.deviceLabel,
        params.ipHash,
        createdAt,
        expiresAt,
      );

    const row = this.db
      .prepare("SELECT * FROM web_pairing_challenges WHERE id = ?")
      .get(id) as Record<string, any>;
    return this.mapChallenge(row);
  }

  async getChallengeForBrowser(
    challengeId: string,
    browserSecret: string | undefined,
    now: Date = new Date(),
  ): Promise<PairingChallengeRecord> {
    const row = this.db
      .prepare("SELECT * FROM web_pairing_challenges WHERE id = ?")
      .get(challengeId) as Record<string, any> | undefined;
    if (!row) {
      throw new PairingStoreError("Challenge not found", 404, "challenge_not_found");
    }
    const challenge = this.mapChallenge(row);
    if (!safeCompareTokenToHash(browserSecret, challenge.browserBindingHash)) {
      throw new PairingStoreError(
        "Pairing challenge is bound to a different browser session",
        403,
        "browser_binding_mismatch",
      );
    }
    if (
      Date.parse(challenge.expiresAt) <= now.getTime() &&
      (challenge.status === "pending" || challenge.status === "scanned")
    ) {
      this.db
        .prepare("UPDATE web_pairing_challenges SET status = 'expired' WHERE id = ?")
        .run(challenge.id);
      challenge.status = "expired";
    }
    return challenge;
  }

  private verifyChallengeSecretFromMobile(
    challengeId: string,
    qrSecret: string,
    now: Date,
  ): PairingChallengeRecord {
    const row = this.db
      .prepare("SELECT * FROM web_pairing_challenges WHERE id = ?")
      .get(challengeId) as Record<string, any> | undefined;
    if (!row) {
      throw new PairingStoreError(
        "QR code is invalid or has expired.",
        404,
        "challenge_not_found",
      );
    }
    const challenge = this.mapChallenge(row);
    if (
      Date.parse(challenge.expiresAt) <= now.getTime() ||
      challenge.status === "expired" ||
      challenge.status === "claimed" ||
      challenge.status === "rejected" ||
      challenge.failedAttempts >= MAX_QR_FAILED_ATTEMPTS
    ) {
      if (challenge.status === "pending" || challenge.status === "scanned") {
        this.db
          .prepare("UPDATE web_pairing_challenges SET status = 'expired' WHERE id = ?")
          .run(challenge.id);
        this.events.emitChallenge({
          challengeId: challenge.id,
          status: "expired",
          expiresAt: challenge.expiresAt,
        });
      }
      throw new PairingStoreError(
        "QR code has expired. Scan the refreshed QR code on your computer.",
        410,
        "challenge_expired",
      );
    }

    if (!safeCompareTokenToHash(qrSecret, challenge.qrSecretHash)) {
      const attempts = challenge.failedAttempts + 1;
      const nextStatus: PairingChallengeStatus =
        attempts >= MAX_QR_FAILED_ATTEMPTS ? "expired" : challenge.status;
      this.db
        .prepare(
          "UPDATE web_pairing_challenges SET failed_attempts = ?, status = ? WHERE id = ?",
        )
        .run(attempts, nextStatus, challenge.id);
      if (nextStatus === "expired") {
        this.events.emitChallenge({
          challengeId: challenge.id,
          status: "expired",
          expiresAt: challenge.expiresAt,
        });
      }
      throw new PairingStoreError("Invalid QR pairing token.", 403, "invalid_qr_secret");
    }

    return challenge;
  }

  async inspectChallengeFromMobile(params: {
    challengeId: string;
    qrSecret: string;
    userId: string;
    now?: Date;
  }): Promise<MobileChallengePreview> {
    const now = params.now ?? new Date();
    const challenge = this.verifyChallengeSecretFromMobile(
      params.challengeId,
      params.qrSecret,
      now,
    );

    if (challenge.scannerUserId && challenge.scannerUserId !== params.userId) {
      throw new PairingStoreError(
        "This QR code was already scanned by another account.",
        409,
        "challenge_already_scanned",
      );
    }
    if (challenge.status !== "pending" && challenge.status !== "scanned") {
      throw new PairingStoreError(
        "This QR code has already been used.",
        409,
        "challenge_already_used",
      );
    }

    const scannedAt = challenge.scannedAt ?? now.toISOString();
    this.db
      .prepare(
        `UPDATE web_pairing_challenges
         SET status = 'scanned', scanner_user_id = ?, scanned_at = ?
         WHERE id = ? AND status IN ('pending', 'scanned')`,
      )
      .run(params.userId, scannedAt, challenge.id);

    this.events.emitChallenge({
      challengeId: challenge.id,
      status: "scanned",
      expiresAt: challenge.expiresAt,
    });

    return {
      challengeId: challenge.id,
      browserName: challenge.browserName,
      osName: challenge.osName,
      deviceLabel: challenge.deviceLabel,
      createdAt: challenge.createdAt,
      expiresAt: challenge.expiresAt,
    };
  }

  async rejectChallengeFromMobile(params: {
    challengeId: string;
    qrSecret: string;
    userId: string;
    now?: Date;
  }): Promise<void> {
    const now = params.now ?? new Date();
    const challenge = this.verifyChallengeSecretFromMobile(
      params.challengeId,
      params.qrSecret,
      now,
    );
    if (challenge.scannerUserId && challenge.scannerUserId !== params.userId) {
      throw new PairingStoreError("Challenge belongs to another scanner", 409, "scanner_mismatch");
    }
    this.db
      .prepare(
        "UPDATE web_pairing_challenges SET status = 'rejected' WHERE id = ? AND status IN ('pending', 'scanned')",
      )
      .run(challenge.id);
    this.events.emitChallenge({
      challengeId: challenge.id,
      status: "rejected",
      expiresAt: challenge.expiresAt,
    });
  }

  async approveChallengeFromMobile(
    input: ApproveChallengeInput,
    now: Date = new Date(),
  ): Promise<ApprovedWebDevice> {
    const challenge = this.verifyChallengeSecretFromMobile(
      input.challengeId,
      input.qrSecret,
      now,
    );

    if (challenge.status !== "scanned" || challenge.scannerUserId !== input.userId) {
      throw new PairingStoreError(
        "Scan the QR code again before approving.",
        409,
        "challenge_not_scanned",
      );
    }

    const secretId = randomUUID();
    const sessionId = randomUUID();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + WEB_SESSION_TTL_MS).toISOString();
    const sanitized = sanitizeProviderSecret({
      ...input.tokenPayload,
      provider: input.provider,
      baseURL: input.baseURL,
    });
    const ciphertext = encryptProviderSecret(sanitized, this.providerSecretKey);

    const confirmationCode = input.requireConfirmCode ? generateConfirmCode() : null;
    const challengeExpiresAt = confirmationCode
      ? new Date(now.getTime() + CONFIRM_CODE_TTL_MS).toISOString()
      : challenge.expiresAt;

    // Unclaimed placeholder token hash until the bound browser redeems the challenge.
    const unclaimedHash = sha256Hex(`unclaimed:${randomUUID()}:${generateOpaqueToken(32)}`);
    const unclaimedCsrf = sha256Hex(`unclaimed-csrf:${randomUUID()}`);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const currentRow = this.db
        .prepare("SELECT status, scanner_user_id FROM web_pairing_challenges WHERE id = ?")
        .get(challenge.id) as Record<string, any> | undefined;
      if (
        !currentRow ||
        currentRow.status !== "scanned" ||
        currentRow.scanner_user_id !== input.userId
      ) {
        throw new PairingStoreError("QR challenge was already processed.", 409, "challenge_race");
      }

      this.db
        .prepare(
          "INSERT INTO encrypted_secrets (id, user_id, ciphertext, created_at) VALUES (?, ?, ?, ?)",
        )
        .run(secretId, input.userId, ciphertext, nowIso);

      this.db
        .prepare(
          `INSERT INTO web_sessions (
            id, user_id, linked_account_id, provider, provider_user_id, base_url,
            student_name, class_name, school_name, secret_id,
            session_token_hash, csrf_token_hash, user_agent_family,
            browser_name, os_name, device_label,
            created_at, last_active_at, rotated_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          sessionId,
          input.userId,
          input.linkedAccountId ?? null,
          input.provider,
          input.providerUserId ?? null,
          input.baseURL,
          input.studentName.trim().slice(0, 120) || "Student",
          input.className?.trim().slice(0, 40) ?? null,
          input.schoolName?.trim().slice(0, 160) ?? null,
          secretId,
          unclaimedHash,
          unclaimedCsrf,
          challenge.userAgentFamily,
          challenge.browserName,
          challenge.osName,
          challenge.deviceLabel,
          nowIso,
          nowIso,
          nowIso,
          expiresAt,
        );

      this.db
        .prepare(
          `UPDATE web_pairing_challenges
           SET status = 'approved', web_session_id = ?, approved_at = ?,
               confirm_code_hash = ?, confirm_failed_attempts = 0, expires_at = ?
           WHERE id = ? AND status = 'scanned'`,
        )
        .run(
          sessionId,
          nowIso,
          confirmationCode ? confirmCodeHash(challenge.id, confirmationCode) : null,
          challengeExpiresAt,
          challenge.id,
        );

      this.db
        .prepare(
          "INSERT INTO audit_logs (id, user_id, event_name, metadata_json, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(
          randomUUID(),
          input.userId,
          "web_session_linked",
          JSON.stringify({
            webSessionId: sessionId,
            browserName: challenge.browserName,
            osName: challenge.osName,
          }),
          nowIso,
        );

      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    this.events.emitChallenge({
      challengeId: challenge.id,
      status: "approved",
      expiresAt: challengeExpiresAt,
      requiresCode: confirmationCode != null,
    });

    const created = this.db
      .prepare("SELECT * FROM web_sessions WHERE id = ?")
      .get(sessionId) as Record<string, any>;
    return {
      ...toLinkedWebDevice(this.mapSession(created)),
      ...(confirmationCode
        ? { confirmationCode, confirmationExpiresAt: challengeExpiresAt }
        : {}),
    };
  }

  async claimChallengeForBrowser(params: {
    challengeId: string;
    browserSecret: string | undefined;
    userAgentFamily: string;
    confirmCode?: string;
    now?: Date;
  }): Promise<ClaimedWebSessionResult> {
    const now = params.now ?? new Date();
    const nowIso = now.toISOString();

    let committed = false;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare("SELECT * FROM web_pairing_challenges WHERE id = ?")
        .get(params.challengeId) as Record<string, any> | undefined;
      if (!row) {
        throw new PairingStoreError("Challenge not found", 404, "challenge_not_found");
      }
      const challenge = this.mapChallenge(row);

      if (!safeCompareTokenToHash(params.browserSecret, challenge.browserBindingHash)) {
        throw new PairingStoreError(
          "Pairing challenge is bound to a different browser session",
          403,
          "browser_binding_mismatch",
        );
      }

      if (challenge.status === "claimed" || challenge.claimedAt != null) {
        // Replay defense: commit the session revocation before throwing 409!
        if (challenge.webSessionId) {
          this.revokeSessionInternal(challenge.webSessionId, "challenge_replay_detected", nowIso);
        }
        this.db.exec("COMMIT");
        committed = true;
        throw new PairingStoreError(
          "Pairing challenge has already been claimed.",
          409,
          "challenge_already_claimed",
        );
      }

      if (Date.parse(challenge.expiresAt) + 30_000 <= now.getTime()) {
        throw new PairingStoreError("Pairing challenge expired.", 410, "challenge_expired");
      }

      if (challenge.status !== "approved" || !challenge.webSessionId) {
        throw new PairingStoreError(
          "Pairing challenge has not been approved yet.",
          409,
          "challenge_not_approved",
        );
      }

      if (!userAgentOsCompatible(challenge.userAgentFamily, params.userAgentFamily)) {
        throw new PairingStoreError(
          "Browser environment changed during pairing.",
          403,
          "environment_mismatch",
        );
      }

      const sessionRow = this.db
        .prepare("SELECT * FROM web_sessions WHERE id = ? AND revoked_at IS NULL")
        .get(challenge.webSessionId) as Record<string, any> | undefined;
      if (!sessionRow) {
        throw new PairingStoreError("Web session was revoked.", 410, "session_revoked");
      }

      if (row.confirm_code_hash) {
        const confirmCode = normalizeConfirmCode(params.confirmCode);
        if (!confirmCode) {
          throw new PairingStoreError(
            "Enter the code shown in Gradey",
            409,
            "confirmation_code_required",
          );
        }
        if (
          !safeCompareHex(
            confirmCodeHash(challenge.id, confirmCode),
            String(row.confirm_code_hash),
          )
        ) {
          const usedAttempts = Number(row.confirm_failed_attempts ?? 0) + 1;
          const locked = usedAttempts >= MAX_CONFIRM_CODE_ATTEMPTS;
          this.db
            .prepare(
              `UPDATE web_pairing_challenges
               SET confirm_failed_attempts = ?, status = ?
               WHERE id = ?`,
            )
            .run(usedAttempts, locked ? "expired" : "approved", challenge.id);
          if (locked) {
            this.revokeSessionInternal(
              challenge.webSessionId,
              "confirmation_code_failed",
              nowIso,
            );
          }
          // The failed attempt has to survive the error below.
          this.db.exec("COMMIT");
          committed = true;
          throw locked
            ? new PairingStoreError(
                "Too many wrong codes. Scan a new QR code.",
                410,
                "confirmation_code_locked",
              )
            : new PairingStoreError(
                "That code does not match",
                403,
                "confirmation_code_invalid",
              );
        }
      }

      const sessionToken = generateOpaqueToken(32);
      const csrfToken = generateOpaqueToken(32);

      this.db
        .prepare(
          `UPDATE web_pairing_challenges
           SET status = 'claimed', claimed_at = ?
           WHERE id = ? AND status = 'approved'`,
        )
        .run(nowIso, challenge.id);

      this.db
        .prepare(
          `UPDATE web_sessions
           SET session_token_hash = ?, csrf_token_hash = ?, last_active_at = ?, rotated_at = ?
           WHERE id = ?`,
        )
        .run(
          sha256Hex(sessionToken),
          sha256Hex(csrfToken),
          nowIso,
          nowIso,
          challenge.webSessionId,
        );

      const updatedSession = this.db
        .prepare("SELECT * FROM web_sessions WHERE id = ?")
        .get(challenge.webSessionId) as Record<string, any>;

      this.db.exec("COMMIT");
      committed = true;

      return {
        sessionToken,
        csrfToken,
        session: toWebSessionSummary(this.mapSession(updatedSession)),
      };
    } catch (error) {
      if (!committed) {
        this.db.exec("ROLLBACK");
      }
      throw error;
    }
  }

  async authenticateWebSession(params: {
    sessionToken: string | undefined;
    userAgentFamily: string;
    allowRotation?: boolean;
    now?: Date;
  }): Promise<AuthenticatedWebSessionResult | null> {
    if (!params.sessionToken) return null;
    const now = params.now ?? new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const incomingHash = sha256Hex(params.sessionToken);

    let row = this.db
      .prepare(
        "SELECT * FROM web_sessions WHERE session_token_hash = ? AND revoked_at IS NULL",
      )
      .get(incomingHash) as Record<string, any> | undefined;

    let matchedPreviousGrace = false;
    if (!row) {
      row = this.db
        .prepare(
          "SELECT * FROM web_sessions WHERE previous_session_token_hash = ? AND revoked_at IS NULL",
        )
        .get(incomingHash) as Record<string, any> | undefined;
      if (row) {
        const graceUntil = row.previous_token_grace_until
          ? Date.parse(String(row.previous_token_grace_until))
          : 0;
        if (graceUntil > nowMs) {
          matchedPreviousGrace = true;
        } else {
          // Replaying a rotated-out session token after grace period -> suspected token theft; revoke session!
          this.revokeSessionInternal(String(row.id), "rotated_token_reuse", nowIso);
          return null;
        }
      }
    }

    if (!row) return null;
    const session = this.mapSession(row);

    // Check absolute expiry and idle expiry
    if (
      Date.parse(session.expiresAt) <= nowMs ||
      Date.parse(session.lastActiveAt) + WEB_SESSION_IDLE_TTL_MS <= nowMs
    ) {
      this.revokeSessionInternal(session.id, "session_expired", nowIso);
      return null;
    }

    // Session hijacking mitigation: prevent cross-OS cookie replay
    if (!userAgentOsCompatible(session.userAgentFamily, params.userAgentFamily)) {
      return null;
    }

    // Rotate session cookie token periodically on primary token hits
    const needsRotation =
      params.allowRotation === true &&
      !matchedPreviousGrace &&
      Date.parse(session.rotatedAt) + WEB_SESSION_ROTATION_INTERVAL_MS <= nowMs;

    if (needsRotation) {
      const nextToken = generateOpaqueToken(32);
      const nextCsrf = generateOpaqueToken(32);
      const graceUntil = new Date(nowMs + ROTATED_TOKEN_GRACE_MS).toISOString();
      this.db
        .prepare(
          `UPDATE web_sessions
           SET previous_session_token_hash = session_token_hash,
               previous_token_grace_until = ?,
               session_token_hash = ?,
               csrf_token_hash = ?,
               rotated_at = ?,
               last_active_at = ?
           WHERE id = ? AND revoked_at IS NULL`,
        )
        .run(
          graceUntil,
          sha256Hex(nextToken),
          sha256Hex(nextCsrf),
          nowIso,
          nowIso,
          session.id,
        );

      const refreshed = this.db
        .prepare("SELECT * FROM web_sessions WHERE id = ?")
        .get(session.id) as Record<string, any>;
      return {
        record: this.mapSession(refreshed),
        rotatedSessionToken: nextToken,
        rotatedCsrfToken: nextCsrf,
      };
    }

    return { record: session };
  }

  async readSessionProviderSecret(session: StoredWebSession): Promise<Record<string, unknown> | null> {
    const sessionId = session.id;
    const row = this.db
      .prepare(
        `SELECT s.ciphertext
         FROM web_sessions ws
         JOIN encrypted_secrets s ON s.id = ws.secret_id
         WHERE ws.id = ? AND ws.revoked_at IS NULL`,
      )
      .get(sessionId) as { ciphertext: Uint8Array } | undefined;
    if (!row?.ciphertext) return null;
    return decryptProviderSecret(row.ciphertext, this.providerSecretKey);
  }

  async updateSessionProviderSecret(
    session: StoredWebSession,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const sessionId = session.id;
    const userId = session.userId;
    const row = this.db
      .prepare(
        "SELECT secret_id FROM web_sessions WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
      )
      .get(sessionId, userId) as { secret_id: string | null } | undefined;
    if (!row?.secret_id) {
      throw new PairingStoreError("Session is no longer active", 401, "session_revoked");
    }
    const ciphertext = encryptProviderSecret(payload, this.providerSecretKey);
    this.db
      .prepare(
        "UPDATE encrypted_secrets SET ciphertext = ?, rotated_at = ? WHERE id = ? AND user_id = ?",
      )
      .run(ciphertext, new Date().toISOString(), row.secret_id, userId);
  }

  async touchSessionActivity(session: StoredWebSession, now: Date = new Date()): Promise<void> {
    const sessionId = session.id;
    const row = this.db
      .prepare("SELECT last_active_at FROM web_sessions WHERE id = ? AND revoked_at IS NULL")
      .get(sessionId) as { last_active_at: string } | undefined;
    if (!row) return;
    if (now.getTime() - Date.parse(row.last_active_at) < 30_000) return;
    this.db
      .prepare("UPDATE web_sessions SET last_active_at = ? WHERE id = ?")
      .run(now.toISOString(), sessionId);
  }

  async listDevicesForUser(owner: SessionOwner, now: Date = new Date()): Promise<LinkedWebDevice[]> {
    const userId = owner.userId;
    const rows = this.db
      .prepare(
        `SELECT * FROM web_sessions
         WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY last_active_at DESC`,
      )
      .all(userId, now.toISOString()) as Array<Record<string, any>>;
    return rows.map((r) => toLinkedWebDevice(this.mapSession(r)));
  }

  private revokeSessionInternal(sessionId: string, reason: string, nowIso: string): boolean {
    const existing = this.db
      .prepare("SELECT id, user_id, secret_id, revoked_at FROM web_sessions WHERE id = ?")
      .get(sessionId) as Record<string, any> | undefined;
    if (!existing) return false;

    this.db
      .prepare(
        `UPDATE web_sessions
         SET revoked_at = COALESCE(revoked_at, ?),
             revoke_reason = COALESCE(revoke_reason, ?),
             secret_id = NULL,
             previous_session_token_hash = NULL,
             previous_token_grace_until = NULL
         WHERE id = ?`,
      )
      .run(nowIso, reason, sessionId);

    if (existing.secret_id) {
      this.db
        .prepare("DELETE FROM encrypted_secrets WHERE id = ? AND user_id = ?")
        .run(String(existing.secret_id), String(existing.user_id));
    }

    this.events.emitSession({
      sessionId,
      type: "revoked",
      reason,
    });
    return true;
  }

  async revokeSessionByBrowser(
    session: StoredWebSession,
    reason = "browser_logout",
    now: Date = new Date(),
  ): Promise<void> {
    const sessionId = session.id;
    this.revokeSessionInternal(sessionId, reason, now.toISOString());
  }

  async revokeSessionForUser(
    owner: SessionOwner,
    sessionId: string,
    reason = "mobile_revoked",
    now: Date = new Date(),
  ): Promise<boolean> {
    const userId = owner.userId;
    const row = this.db
      .prepare("SELECT id FROM web_sessions WHERE id = ? AND user_id = ?")
      .get(sessionId, userId) as { id: string } | undefined;
    if (!row) return false;
    return this.revokeSessionInternal(sessionId, reason, now.toISOString());
  }

  async revokeAllSessionsForUser(
    owner: SessionOwner,
    reason = "mobile_revoked_all",
    now: Date = new Date(),
  ): Promise<number> {
    const userId = owner.userId;
    const nowIso = now.toISOString();
    const active = this.db
      .prepare("SELECT id FROM web_sessions WHERE user_id = ? AND revoked_at IS NULL")
      .all(userId) as Array<{ id: string }>;
    for (const item of active) {
      this.revokeSessionInternal(item.id, reason, nowIso);
    }
    return active.length;
  }

  async getAccountHub(
    session: StoredWebSession,
    now: Date = new Date(),
  ): Promise<GradeyAccountHubResponse> {
    const prof = this.db
      .prepare("SELECT * FROM local_profiles WHERE user_id = ?")
      .get(session.userId) as Record<string, any> | undefined;
    const prefs = this.db
      .prepare("SELECT * FROM local_notification_preferences WHERE user_id = ?")
      .get(session.userId) as Record<string, any> | undefined;
    const devices = await this.listDevicesForUser(sessionOwner(session), now);

    return {
      profile: {
        id: session.userId,
        email: prof?.email ? String(prof.email) : null,
        fullName: prof?.full_name ? String(prof.full_name) : null,
        avatarURL: null,
        activeSchoolAccountId: session.linkedAccountId,
        createdAt: session.createdAt,
      },
      linkedAccounts: [
        {
          id: session.linkedAccountId ?? `school-${session.id}`,
          provider: session.provider,
          providerUserID: session.providerUserId,
          displayName: session.studentName,
          schoolName: session.schoolName,
          canteenName: null,
          status: "active",
          notificationsEnabled: true,
          lastPolledAt: null,
          lastSyncedAt: session.lastActiveAt,
          actionRequiredReason: null,
        },
      ],
      notificationPreferences: {
        new_marks_enabled: prefs ? Boolean(prefs.new_marks_enabled) : true,
        lock_screen_detail: (prefs?.lock_screen_detail ?? "mark_and_subject") as GradeyNotificationPreferences["lock_screen_detail"],
        quiet_hours_enabled: prefs ? Boolean(prefs.quiet_hours_enabled) : false,
        quiet_hours_start_minute: prefs ? Number(prefs.quiet_hours_start_minute) : 22 * 60,
        quiet_hours_end_minute: prefs ? Number(prefs.quiet_hours_end_minute) : 6 * 60,
        quiet_hours_time_zone: prefs?.quiet_hours_time_zone
          ? String(prefs.quiet_hours_time_zone)
          : "Europe/Prague",
        updated_at: prefs?.updated_at ? String(prefs.updated_at) : null,
      },
      webDevices: devices,
      currentSessionId: session.id,
    };
  }

  async updateProfileName(session: StoredWebSession, fullName: string): Promise<GradeyAccountProfile> {
    const userId = session.userId;
    const trimmed = fullName.trim();
    if (trimmed.length > 80) {
      throw new PairingStoreError("Name must be 80 characters or fewer.", 422, "name_too_long");
    }
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO local_profiles (user_id, full_name, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET full_name = excluded.full_name, updated_at = excluded.updated_at`,
      )
      .run(userId, trimmed || null, nowIso);
    return {
      id: userId,
      email: null,
      fullName: trimmed || null,
      avatarURL: null,
      activeSchoolAccountId: null,
      createdAt: nowIso,
    };
  }

  async updateNotificationPreferences(
    session: StoredWebSession,
    preferences: Partial<GradeyNotificationPreferences>,
  ): Promise<GradeyNotificationPreferences> {
    const userId = session.userId;
    const cur = this.db
      .prepare("SELECT * FROM local_notification_preferences WHERE user_id = ?")
      .get(userId) as Record<string, any> | undefined;
    const next: GradeyNotificationPreferences = {
      new_marks_enabled:
        typeof preferences.new_marks_enabled === "boolean"
          ? preferences.new_marks_enabled
          : cur
            ? Boolean(cur.new_marks_enabled)
            : true,
      lock_screen_detail:
        preferences.lock_screen_detail === "private_summary" ||
        preferences.lock_screen_detail === "mark_and_subject" ||
        preferences.lock_screen_detail === "full_details"
          ? preferences.lock_screen_detail
          : ((cur?.lock_screen_detail as GradeyNotificationPreferences["lock_screen_detail"]) ??
            "mark_and_subject"),
      quiet_hours_enabled:
        typeof preferences.quiet_hours_enabled === "boolean"
          ? preferences.quiet_hours_enabled
          : cur
            ? Boolean(cur.quiet_hours_enabled)
            : false,
      quiet_hours_start_minute:
        typeof preferences.quiet_hours_start_minute === "number" &&
        preferences.quiet_hours_start_minute >= 0 &&
        preferences.quiet_hours_start_minute < 1440
          ? Math.floor(preferences.quiet_hours_start_minute)
          : cur
            ? Number(cur.quiet_hours_start_minute)
            : 1320,
      quiet_hours_end_minute:
        typeof preferences.quiet_hours_end_minute === "number" &&
        preferences.quiet_hours_end_minute >= 0 &&
        preferences.quiet_hours_end_minute < 1440
          ? Math.floor(preferences.quiet_hours_end_minute)
          : cur
            ? Number(cur.quiet_hours_end_minute)
            : 360,
      quiet_hours_time_zone:
        typeof preferences.quiet_hours_time_zone === "string" &&
        preferences.quiet_hours_time_zone.trim()
          ? preferences.quiet_hours_time_zone.trim()
          : cur?.quiet_hours_time_zone
            ? String(cur.quiet_hours_time_zone)
            : "Europe/Prague",
      updated_at: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO local_notification_preferences (
          user_id, new_marks_enabled, lock_screen_detail, quiet_hours_enabled,
          quiet_hours_start_minute, quiet_hours_end_minute, quiet_hours_time_zone, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          new_marks_enabled = excluded.new_marks_enabled,
          lock_screen_detail = excluded.lock_screen_detail,
          quiet_hours_enabled = excluded.quiet_hours_enabled,
          quiet_hours_start_minute = excluded.quiet_hours_start_minute,
          quiet_hours_end_minute = excluded.quiet_hours_end_minute,
          quiet_hours_time_zone = excluded.quiet_hours_time_zone,
          updated_at = excluded.updated_at`,
      )
      .run(
        userId,
        next.new_marks_enabled ? 1 : 0,
        next.lock_screen_detail,
        next.quiet_hours_enabled ? 1 : 0,
        next.quiet_hours_start_minute,
        next.quiet_hours_end_minute,
        next.quiet_hours_time_zone,
        next.updated_at,
      );
    return next;
  }

  async exportUserData(session: StoredWebSession): Promise<Record<string, unknown>> {
    const userId = session.userId;
    const sessions = this.db
      .prepare(
        `SELECT id, user_id, provider, base_url, student_name, class_name, school_name,
                browser_name, os_name, device_label, created_at, last_active_at, expires_at, revoked_at
         FROM web_sessions WHERE user_id = ?`,
      )
      .all(userId);
    const prof = this.db
      .prepare("SELECT * FROM local_profiles WHERE user_id = ?")
      .get(userId);
    return {
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      profile: prof ?? { id: userId },
      webSessions: sessions,
    };
  }
}

// MARK: - Supabase PostgreSQL Store (Production Cloud Integration)

export class SupabaseWebDeviceStore implements WebDeviceStore {
  public readonly events = new PairingEventBus();
  public readonly isDistributed = true;
  public readonly supabase: SupabaseClient;

  constructor(
    supabaseUrl: string,
    serviceRoleKey: string,
    private readonly providerSecretKey: string,
  ) {
    if (!providerSecretKey || providerSecretKey.length < 32) {
      throw new Error("PROVIDER_SECRET_KEY must be at least 32 characters");
    }
    this.supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false },
    });
  }

  private mapChallenge(row: Record<string, any>): PairingChallengeRecord {
    return {
      id: String(row.id),
      qrSecretHash: String(row.qr_secret_hash),
      browserBindingHash: String(row.browser_binding_hash),
      userAgentFamily: String(row.user_agent_family),
      browserName: String(row.browser_name),
      osName: String(row.os_name),
      deviceLabel: String(row.device_label),
      ipHash: row.ip_hash ?? null,
      status: row.status as PairingChallengeStatus,
      scannerUserId: row.scanner_user_id ?? null,
      webSessionId: row.web_session_id ?? null,
      failedAttempts: Number(row.failed_attempts ?? 0),
      createdAt: String(row.created_at),
      scannedAt: row.scanned_at ?? null,
      approvedAt: row.approved_at ?? null,
      claimedAt: row.claimed_at ?? null,
      expiresAt: String(row.expires_at),
      requiresCode: Boolean(row.confirm_code_hash),
    };
  }

  private mapSession(row: Record<string, any>): StoredWebSession {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      linkedAccountId: row.linked_account_id ?? null,
      provider: row.provider as SchoolProvider,
      providerUserId: row.provider_user_id ?? null,
      baseURL: String(row.base_url),
      studentName: String(row.student_name),
      className: row.class_name ?? null,
      schoolName: row.school_name ?? null,
      sessionTokenHash: String(row.session_token_hash),
      previousSessionTokenHash: row.previous_session_token_hash ?? null,
      previousTokenGraceUntil: row.previous_token_grace_until ?? null,
      csrfTokenHash: String(row.csrf_token_hash),
      userAgentFamily: String(row.user_agent_family),
      browserName: String(row.browser_name),
      osName: String(row.os_name),
      deviceLabel: String(row.device_label),
      createdAt: String(row.created_at),
      lastActiveAt: String(row.last_active_at),
      rotatedAt: String(row.rotated_at),
      expiresAt: String(row.expires_at),
      revokedAt: row.revoked_at ?? null,
      revokeReason: row.revoke_reason ?? null,
    };
  }

  async isSessionActive(sessionId: string): Promise<boolean> {
    const { data, error } = await this.supabase
      .from("web_sessions")
      .select("id,expires_at")
      .eq("id", sessionId)
      .is("revoked_at", null)
      .maybeSingle();
    if (error) throw error;
    return !!data && Date.parse(String(data.expires_at)) > Date.now();
  }

  async createChallenge(params: {
    qrSecretHash: string;
    browserBindingHash: string;
    userAgentFamily: string;
    browserName: string;
    osName: string;
    deviceLabel: string;
    ipHash: string | null;
    now?: Date;
  }): Promise<PairingChallengeRecord> {
    const now = params.now ?? new Date();
    const expiresAt = new Date(now.getTime() + QR_CHALLENGE_TTL_MS).toISOString();
    const { data, error } = await this.supabase
      .from("web_pairing_challenges")
      .insert({
        qr_secret_hash: params.qrSecretHash,
        browser_binding_hash: params.browserBindingHash,
        user_agent_family: params.userAgentFamily,
        browser_name: params.browserName,
        os_name: params.osName,
        device_label: params.deviceLabel,
        ip_hash: params.ipHash,
        status: "pending",
        expires_at: expiresAt,
      })
      .select("*")
      .single();
    if (error || !data) throw new Error(error?.message ?? "Failed to create QR challenge");
    return this.mapChallenge(data);
  }

  async getChallengeForBrowser(
    challengeId: string,
    browserSecret: string | undefined,
    now: Date = new Date(),
  ): Promise<PairingChallengeRecord> {
    const { data, error } = await this.supabase
      .from("web_pairing_challenges")
      .select("*")
      .eq("id", challengeId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new PairingStoreError("Challenge not found", 404, "challenge_not_found");
    const challenge = this.mapChallenge(data);
    if (!safeCompareTokenToHash(browserSecret, challenge.browserBindingHash)) {
      throw new PairingStoreError(
        "Pairing challenge is bound to a different browser session",
        403,
        "browser_binding_mismatch",
      );
    }
    if (
      Date.parse(challenge.expiresAt) <= now.getTime() &&
      (challenge.status === "pending" || challenge.status === "scanned")
    ) {
      await this.supabase
        .from("web_pairing_challenges")
        .update({ status: "expired" })
        .eq("id", challenge.id);
      challenge.status = "expired";
    }
    return challenge;
  }

  private async verifyChallengeSecret(
    challengeId: string,
    qrSecret: string,
    now: Date,
  ): Promise<PairingChallengeRecord> {
    const { data, error } = await this.supabase
      .from("web_pairing_challenges")
      .select("*")
      .eq("id", challengeId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) {
      throw new PairingStoreError("QR code is invalid or has expired.", 404, "challenge_not_found");
    }
    const challenge = this.mapChallenge(data);
    if (
      Date.parse(challenge.expiresAt) <= now.getTime() ||
      challenge.status === "expired" ||
      challenge.status === "claimed" ||
      challenge.status === "rejected" ||
      challenge.failedAttempts >= MAX_QR_FAILED_ATTEMPTS
    ) {
      throw new PairingStoreError("QR code has expired.", 410, "challenge_expired");
    }
    if (!safeCompareHex(sha256Hex(qrSecret), challenge.qrSecretHash)) {
      const attempts = challenge.failedAttempts + 1;
      const nextStatus: PairingChallengeStatus =
        attempts >= MAX_QR_FAILED_ATTEMPTS ? "expired" : challenge.status;
      await this.supabase
        .from("web_pairing_challenges")
        .update({ failed_attempts: attempts, status: nextStatus })
        .eq("id", challenge.id);
      throw new PairingStoreError("Invalid QR pairing token.", 403, "invalid_qr_secret");
    }
    return challenge;
  }

  async inspectChallengeFromMobile(params: {
    challengeId: string;
    qrSecret: string;
    userId: string;
    now?: Date;
  }): Promise<MobileChallengePreview> {
    const now = params.now ?? new Date();
    const challenge = await this.verifyChallengeSecret(params.challengeId, params.qrSecret, now);
    if (challenge.scannerUserId && challenge.scannerUserId !== params.userId) {
      throw new PairingStoreError("QR code already scanned", 409, "challenge_already_scanned");
    }
    if (challenge.status !== "pending" && challenge.status !== "scanned") {
      throw new PairingStoreError("QR code already used", 409, "challenge_already_used");
    }
    const { data, error } = await this.supabase
      .from("web_pairing_challenges")
      .update({
        status: "scanned",
        scanner_user_id: params.userId,
        scanned_at: challenge.scannedAt ?? now.toISOString(),
      })
      .eq("id", challenge.id)
      .in("status", ["pending", "scanned"])
      .select("*")
      .maybeSingle();
    if (error || !data) {
      throw new PairingStoreError("QR code is no longer available", 409, "challenge_unavailable");
    }
    const updated = this.mapChallenge(data);
    this.events.emitChallenge({
      challengeId: updated.id,
      status: "scanned",
      expiresAt: updated.expiresAt,
    });
    return {
      challengeId: updated.id,
      browserName: updated.browserName,
      osName: updated.osName,
      deviceLabel: updated.deviceLabel,
      createdAt: updated.createdAt,
      expiresAt: updated.expiresAt,
    };
  }

  async rejectChallengeFromMobile(params: {
    challengeId: string;
    qrSecret: string;
    userId: string;
    now?: Date;
  }): Promise<void> {
    const now = params.now ?? new Date();
    const challenge = await this.verifyChallengeSecret(params.challengeId, params.qrSecret, now);
    if (challenge.scannerUserId && challenge.scannerUserId !== params.userId) {
      throw new PairingStoreError("Challenge belongs to another scanner", 409, "scanner_mismatch");
    }
    await this.supabase
      .from("web_pairing_challenges")
      .update({ status: "rejected" })
      .eq("id", challenge.id)
      .in("status", ["pending", "scanned"]);
    this.events.emitChallenge({
      challengeId: challenge.id,
      status: "rejected",
      expiresAt: challenge.expiresAt,
    });
  }

  async approveChallengeFromMobile(
    input: ApproveChallengeInput,
    now: Date = new Date(),
  ): Promise<ApprovedWebDevice> {
    const challenge = await this.verifyChallengeSecret(input.challengeId, input.qrSecret, now);
    if (challenge.status !== "scanned" || challenge.scannerUserId !== input.userId) {
      throw new PairingStoreError("Scan the QR code again before approving.", 409, "challenge_not_scanned");
    }

    const sanitized = sanitizeProviderSecret({
      ...input.tokenPayload,
      provider: input.provider,
      baseURL: input.baseURL,
    });
    const { data: secretId, error: secretError } = await this.supabase.rpc("store_provider_secret", {
      p_user_id: input.userId,
      p_payload: sanitized,
      p_key: this.providerSecretKey,
    });
    if (secretError || !secretId) throw new Error(secretError?.message ?? "Could not store secret");

    const placeholderHash = sha256Hex(`unclaimed:${randomUUID()}:${generateOpaqueToken(32)}`);
    const placeholderCsrf = sha256Hex(`unclaimed-csrf:${randomUUID()}`);

    const { data: sessionRow, error: sessionError } = await this.supabase
      .from("web_sessions")
      .insert({
        user_id: input.userId,
        linked_account_id: input.linkedAccountId ?? null,
        provider: input.provider,
        provider_user_id: input.providerUserId ?? null,
        base_url: input.baseURL,
        student_name: input.studentName.trim().slice(0, 120) || "Student",
        class_name: input.className?.trim().slice(0, 40) ?? null,
        school_name: input.schoolName?.trim().slice(0, 160) ?? null,
        secret_id: secretId,
        session_token_hash: placeholderHash,
        csrf_token_hash: placeholderCsrf,
        user_agent_family: challenge.userAgentFamily,
        browser_name: challenge.browserName,
        os_name: challenge.osName,
        device_label: challenge.deviceLabel,
        expires_at: new Date(now.getTime() + WEB_SESSION_TTL_MS).toISOString(),
      })
      .select("*")
      .single();
    if (sessionError || !sessionRow) {
      throw new Error(sessionError?.message ?? "Failed to create web session");
    }

    const confirmationCode = input.requireConfirmCode ? generateConfirmCode() : null;
    const challengeExpiresAt = confirmationCode
      ? new Date(now.getTime() + CONFIRM_CODE_TTL_MS).toISOString()
      : challenge.expiresAt;
    const { data: approvedRow, error: approveError } = await this.supabase
      .from("web_pairing_challenges")
      .update({
        status: "approved",
        web_session_id: sessionRow.id,
        approved_at: now.toISOString(),
        ...(confirmationCode
          ? {
              confirm_code_hash: confirmCodeHash(challenge.id, confirmationCode),
              confirm_failed_attempts: 0,
              expires_at: challengeExpiresAt,
            }
          : {}),
      })
      .eq("id", challenge.id)
      .eq("status", "scanned")
      .eq("scanner_user_id", input.userId)
      .select("*")
      .maybeSingle();

    if (approveError || !approvedRow) {
      await this.supabase.rpc("revoke_web_session", {
        p_user_id: input.userId,
        p_session_id: sessionRow.id,
        p_reason: "challenge_race_cleanup",
      });
      throw new PairingStoreError("QR challenge could not be approved", 409, "challenge_race");
    }

    await this.supabase.from("account_audit_logs").insert({
      user_id: input.userId,
      linked_account_id: input.linkedAccountId ?? null,
      event_name: "web_session_linked",
      metadata: {
        web_session_id: sessionRow.id,
        browser_name: challenge.browserName,
        os_name: challenge.osName,
      },
    });

    this.events.emitChallenge({
      challengeId: challenge.id,
      status: "approved",
      expiresAt: challengeExpiresAt,
      requiresCode: confirmationCode != null,
    });

    return {
      ...toLinkedWebDevice(this.mapSession(sessionRow)),
      ...(confirmationCode
        ? { confirmationCode, confirmationExpiresAt: challengeExpiresAt }
        : {}),
    };
  }

  async claimChallengeForBrowser(params: {
    challengeId: string;
    browserSecret: string | undefined;
    userAgentFamily: string;
    confirmCode?: string;
    now?: Date;
  }): Promise<ClaimedWebSessionResult> {
    const now = params.now ?? new Date();
    const nowIso = now.toISOString();
    const challenge = await this.getChallengeForBrowser(
      params.challengeId,
      params.browserSecret,
      now,
    );

    if (challenge.status === "claimed" || challenge.claimedAt != null) {
      if (challenge.webSessionId && challenge.scannerUserId) {
        await this.revokeSessionForUser(
          { userId: challenge.scannerUserId },
          challenge.webSessionId,
          "challenge_replay_detected",
          now,
        );
      }
      throw new PairingStoreError("Pairing challenge already claimed", 409, "challenge_already_claimed");
    }

    if (Date.parse(challenge.expiresAt) + 30_000 <= now.getTime()) {
      throw new PairingStoreError("Pairing challenge expired", 410, "challenge_expired");
    }
    if (challenge.status !== "approved" || !challenge.webSessionId) {
      throw new PairingStoreError("Challenge not approved yet", 409, "challenge_not_approved");
    }
    if (!userAgentOsCompatible(challenge.userAgentFamily, params.userAgentFamily)) {
      throw new PairingStoreError("Browser environment mismatch", 403, "environment_mismatch");
    }

    if (challenge.requiresCode) {
      const confirmCode = normalizeConfirmCode(params.confirmCode);
      if (!confirmCode) {
        throw new PairingStoreError(
          "Enter the code shown in Gradey",
          409,
          "confirmation_code_required",
        );
      }
      const { data: codeRow, error: codeErr } = await this.supabase
        .from("web_pairing_challenges")
        .select("confirm_code_hash,confirm_failed_attempts")
        .eq("id", challenge.id)
        .maybeSingle();
      if (codeErr || !codeRow) {
        throw new PairingStoreError("Challenge not found", 404, "challenge_not_found");
      }
      // Reserve the attempt before comparing, so parallel guesses cannot share one slot.
      const usedAttempts = Number(codeRow.confirm_failed_attempts ?? 0);
      const { data: reserved } = await this.supabase
        .from("web_pairing_challenges")
        .update({ confirm_failed_attempts: usedAttempts + 1 })
        .eq("id", challenge.id)
        .eq("status", "approved")
        .eq("confirm_failed_attempts", usedAttempts)
        .lt("confirm_failed_attempts", MAX_CONFIRM_CODE_ATTEMPTS)
        .select("id")
        .maybeSingle();
      if (!reserved) {
        throw new PairingStoreError(
          "Too many attempts. Try again shortly.",
          429,
          "confirmation_code_busy",
        );
      }
      if (
        !safeCompareHex(
          confirmCodeHash(challenge.id, confirmCode),
          String(codeRow.confirm_code_hash),
        )
      ) {
        if (usedAttempts + 1 >= MAX_CONFIRM_CODE_ATTEMPTS) {
          await this.supabase
            .from("web_pairing_challenges")
            .update({ status: "expired" })
            .eq("id", challenge.id);
          if (challenge.scannerUserId) {
            await this.revokeSessionForUser(
              { userId: challenge.scannerUserId },
              challenge.webSessionId,
              "confirmation_code_failed",
              now,
            );
          }
          throw new PairingStoreError(
            "Too many wrong codes. Scan a new QR code.",
            410,
            "confirmation_code_locked",
          );
        }
        throw new PairingStoreError(
          "That code does not match",
          403,
          "confirmation_code_invalid",
        );
      }
    }

    const { data: claimed, error: claimErr } = await this.supabase
      .from("web_pairing_challenges")
      .update({ status: "claimed", claimed_at: nowIso })
      .eq("id", challenge.id)
      .eq("status", "approved")
      .is("claimed_at", null)
      .select("*")
      .maybeSingle();

    if (claimErr || !claimed) {
      throw new PairingStoreError("Pairing challenge already claimed", 409, "challenge_already_claimed");
    }

    const sessionToken = generateOpaqueToken(32);
    const csrfToken = generateOpaqueToken(32);
    const { data: updatedSession, error: sessErr } = await this.supabase
      .from("web_sessions")
      .update({
        session_token_hash: sha256Hex(sessionToken),
        csrf_token_hash: sha256Hex(csrfToken),
        last_active_at: nowIso,
        rotated_at: nowIso,
      })
      .eq("id", challenge.webSessionId)
      .is("revoked_at", null)
      .select("*")
      .maybeSingle();

    if (sessErr || !updatedSession) {
      throw new PairingStoreError("Web session is unavailable", 410, "session_revoked");
    }

    return {
      sessionToken,
      csrfToken,
      session: toWebSessionSummary(this.mapSession(updatedSession)),
    };
  }

  async authenticateWebSession(params: {
    sessionToken: string | undefined;
    userAgentFamily: string;
    allowRotation?: boolean;
    now?: Date;
  }): Promise<AuthenticatedWebSessionResult | null> {
    if (!params.sessionToken) return null;
    const now = params.now ?? new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const incomingHash = sha256Hex(params.sessionToken);

    let { data: row } = await this.supabase
      .from("web_sessions")
      .select("*")
      .eq("session_token_hash", incomingHash)
      .is("revoked_at", null)
      .maybeSingle();

    let matchedPreviousGrace = false;
    if (!row) {
      const prev = await this.supabase
        .from("web_sessions")
        .select("*")
        .eq("previous_session_token_hash", incomingHash)
        .is("revoked_at", null)
        .maybeSingle();
      if (prev.data) {
        const graceUntil = prev.data.previous_token_grace_until
          ? Date.parse(String(prev.data.previous_token_grace_until))
          : 0;
        if (graceUntil > nowMs) {
          row = prev.data;
          matchedPreviousGrace = true;
        } else {
          await this.revokeSessionForUser(
            { userId: String(prev.data.user_id) },
            String(prev.data.id),
            "rotated_token_reuse",
            now,
          );
          return null;
        }
      }
    }

    if (!row) return null;
    const session = this.mapSession(row);

    if (
      Date.parse(session.expiresAt) <= nowMs ||
      Date.parse(session.lastActiveAt) + WEB_SESSION_IDLE_TTL_MS <= nowMs
    ) {
      await this.revokeSessionForUser(sessionOwner(session), session.id, "session_expired", now);
      return null;
    }

    if (!userAgentOsCompatible(session.userAgentFamily, params.userAgentFamily)) {
      return null;
    }

    const needsRotation =
      params.allowRotation === true &&
      !matchedPreviousGrace &&
      Date.parse(session.rotatedAt) + WEB_SESSION_ROTATION_INTERVAL_MS <= nowMs;

    if (needsRotation) {
      const nextToken = generateOpaqueToken(32);
      const nextCsrf = generateOpaqueToken(32);
      const graceUntil = new Date(nowMs + ROTATED_TOKEN_GRACE_MS).toISOString();
      const { data: rotated } = await this.supabase
        .from("web_sessions")
        .update({
          previous_session_token_hash: session.sessionTokenHash,
          previous_token_grace_until: graceUntil,
          session_token_hash: sha256Hex(nextToken),
          csrf_token_hash: sha256Hex(nextCsrf),
          rotated_at: nowIso,
          last_active_at: nowIso,
        })
        .eq("id", session.id)
        .is("revoked_at", null)
        .select("*")
        .maybeSingle();
      if (rotated) {
        return {
          record: this.mapSession(rotated),
          rotatedSessionToken: nextToken,
          rotatedCsrfToken: nextCsrf,
        };
      }
    }

    return { record: session };
  }

  async readSessionProviderSecret(session: StoredWebSession): Promise<Record<string, unknown> | null> {
    const { data: row } = await this.supabase
      .from("web_sessions")
      .select("secret_id")
      .eq("id", session.id)
      .is("revoked_at", null)
      .maybeSingle();
    if (!row?.secret_id) return null;
    const { data: secret, error } = await this.supabase.rpc("read_provider_secret", {
      p_secret_id: row.secret_id,
      p_key: this.providerSecretKey,
    });
    if (error || !secret) return null;
    return secret as Record<string, unknown>;
  }

  async updateSessionProviderSecret(
    session: StoredWebSession,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const { data: row } = await this.supabase
      .from("web_sessions")
      .select("secret_id")
      .eq("id", session.id)
      .eq("user_id", session.userId)
      .is("revoked_at", null)
      .maybeSingle();
    if (!row?.secret_id) {
      throw new PairingStoreError("Session is no longer active", 401, "session_revoked");
    }
    const { error } = await this.supabase.rpc("update_provider_secret", {
      p_secret_id: row.secret_id,
      p_user_id: session.userId,
      p_payload: sanitizeProviderSecret(payload),
      p_key: this.providerSecretKey,
    });
    if (error) throw new Error(error.message);
  }

  async touchSessionActivity(session: StoredWebSession, now: Date = new Date()): Promise<void> {
    const sessionId = session.id;
    await this.supabase
      .from("web_sessions")
      .update({ last_active_at: now.toISOString() })
      .eq("id", sessionId)
      .is("revoked_at", null);
  }

  async listDevicesForUser(owner: SessionOwner, now: Date = new Date()): Promise<LinkedWebDevice[]> {
    const userId = owner.userId;
    const { data, error } = await this.supabase
      .from("web_sessions")
      .select("*")
      .eq("user_id", userId)
      .is("revoked_at", null)
      .gt("expires_at", now.toISOString())
      .order("last_active_at", { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []).map((r) => toLinkedWebDevice(this.mapSession(r)));
  }

  async revokeSessionByBrowser(
    session: StoredWebSession,
    reason = "browser_logout",
    _now: Date = new Date(),
  ): Promise<void> {
    const { data } = await this.supabase
      .from("web_sessions")
      .select("user_id")
      .eq("id", session.id)
      .maybeSingle();
    if (!data?.user_id) return;
    await this.revokeSessionForUser({ userId: String(data.user_id) }, session.id, reason);
  }

  async revokeSessionForUser(
    owner: SessionOwner,
    sessionId: string,
    reason = "mobile_revoked",
    _now: Date = new Date(),
  ): Promise<boolean> {
    const userId = owner.userId;
    const { data, error } = await this.supabase.rpc("revoke_web_session", {
      p_user_id: userId,
      p_session_id: sessionId,
      p_reason: reason,
    });
    if (error) throw new Error(error.message);
    if (data) {
      this.events.emitSession({ sessionId, type: "revoked", reason });
    }
    return Boolean(data);
  }

  async revokeAllSessionsForUser(
    owner: SessionOwner,
    reason = "mobile_revoked_all",
    now: Date = new Date(),
  ): Promise<number> {
    const userId = owner.userId;
    const active = await this.listDevicesForUser(owner, now);
    const { data, error } = await this.supabase.rpc("revoke_all_web_sessions", {
      p_user_id: userId,
      p_reason: reason,
    });
    if (error) throw new Error(error.message);
    for (const dev of active) {
      this.events.emitSession({ sessionId: dev.id, type: "revoked", reason });
    }
    return Number(data ?? 0);
  }
}

// MARK: - Supabase Edge Gateway Store (Keeps PROVIDER_SECRET_KEY & Service Role Inside Supabase)

export class SupabaseEdgeWebDeviceStore implements WebDeviceStore {
  public readonly events = new PairingEventBus();
  public readonly isDistributed = true;
  private readonly gatewayUrl: string;

  constructor(
    supabaseUrl: string,
    private readonly supabaseAnonKey: string,
    private readonly gatewaySecret: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    if (!gatewaySecret || gatewaySecret.length < 32) {
      throw new Error("WEB_BFF_GATEWAY_SECRET must be at least 32 characters");
    }
    this.gatewayUrl = `${supabaseUrl.replace(/\/+$/, "")}/functions/v1/web-bff-gateway`;
  }

  private async invoke<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
    const response = await this.fetchImpl(this.gatewayUrl, {
      method: "POST",
      headers: {
        apikey: this.supabaseAnonKey,
        "x-gradey-bff-secret": this.gatewaySecret,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ action, ...payload }),
      signal: AbortSignal.timeout(15_000),
    });

    const data = (await response.json().catch(() => ({}))) as Record<string, any>;
    if (!response.ok) {
      throw new PairingStoreError(
        typeof data?.error === "string" ? data.error : "Gateway request failed",
        response.status,
        typeof data?.code === "string" ? data.code : "gateway_error",
      );
    }
    return data as T;
  }

  // The gateway reads who is asking from the assertion it signed, or from the
  // app's Gradey ID token. sessionId/userId only serve a gateway deployed
  // before it checked assertions; a current gateway ignores them.
  private sessionProof(session: StoredWebSession): Record<string, unknown> {
    return {
      assertion: session.gatewayAssertion,
      sessionId: session.id,
      userId: session.userId,
    };
  }

  private ownerProof(owner: SessionOwner): Record<string, unknown> {
    return {
      assertion: owner.session?.gatewayAssertion,
      mobileAccessToken: owner.mobileAccessToken,
      userId: owner.userId,
    };
  }

  async isSessionActive(sessionId: string): Promise<boolean> {
    const result = await this.invoke<{ active?: boolean }>("session-active", { sessionId });
    if (typeof result?.active !== "boolean") {
      throw new Error("Gateway does not support session-active");
    }
    return result.active;
  }

  async createChallenge(params: {
    qrSecretHash: string;
    browserBindingHash: string;
    userAgentFamily: string;
    browserName: string;
    osName: string;
    deviceLabel: string;
    ipHash: string | null;
  }): Promise<PairingChallengeRecord> {
    const res = await this.invoke<{ challenge: PairingChallengeRecord }>("create-challenge", params);
    return res.challenge;
  }

  async getChallengeForBrowser(
    challengeId: string,
    browserSecret: string | undefined,
  ): Promise<PairingChallengeRecord> {
    const res = await this.invoke<{ challenge: PairingChallengeRecord }>("get-challenge", {
      challengeId,
      browserSecret: browserSecret ?? "",
    });
    return res.challenge;
  }

  async inspectChallengeFromMobile(): Promise<MobileChallengePreview> {
    throw new PairingStoreError(
      "Use the Supabase web-linked-devices function from the mobile client.",
      400,
      "use_supabase_mobile_endpoint",
    );
  }

  async rejectChallengeFromMobile(): Promise<void> {
    throw new PairingStoreError(
      "Use the Supabase web-linked-devices function from the mobile client.",
      400,
      "use_supabase_mobile_endpoint",
    );
  }

  async approveChallengeFromMobile(): Promise<LinkedWebDevice> {
    throw new PairingStoreError(
      "Use the Supabase web-linked-devices function from the mobile client.",
      400,
      "use_supabase_mobile_endpoint",
    );
  }

  async claimChallengeForBrowser(params: {
    challengeId: string;
    browserSecret: string | undefined;
    userAgentFamily: string;
    confirmCode?: string;
  }): Promise<ClaimedWebSessionResult> {
    const res = await this.invoke<{ claimed: ClaimedWebSessionResult }>("claim-challenge", {
      challengeId: params.challengeId,
      browserSecret: params.browserSecret ?? "",
      userAgentFamily: params.userAgentFamily,
      confirmCode: params.confirmCode ?? "",
    });
    return res.claimed;
  }

  async authenticateWebSession(params: {
    sessionToken: string | undefined;
    userAgentFamily: string;
    allowRotation?: boolean;
  }): Promise<AuthenticatedWebSessionResult | null> {
    if (!params.sessionToken) return null;
    const res = await this.invoke<{ result: AuthenticatedWebSessionResult | null }>(
      "authenticate-session",
      {
        sessionToken: params.sessionToken,
        userAgentFamily: params.userAgentFamily,
        allowRotation: params.allowRotation === true,
      },
    );
    return res.result;
  }

  async readSessionProviderSecret(session: StoredWebSession): Promise<Record<string, unknown> | null> {
    const res = await this.invoke<{ secret: Record<string, unknown> | null }>(
      "read-secret",
      this.sessionProof(session),
    );
    return res.secret;
  }

  async updateSessionProviderSecret(
    session: StoredWebSession,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.invoke("update-secret", {
      ...this.sessionProof(session),
      payload: sanitizeProviderSecret(payload),
    });
  }

  async touchSessionActivity(session: StoredWebSession): Promise<void> {
    await this.invoke("touch-session", this.sessionProof(session));
  }

  async listDevicesForUser(owner: SessionOwner): Promise<LinkedWebDevice[]> {
    const res = await this.invoke<{ devices: LinkedWebDevice[] }>(
      "list-user-devices",
      this.ownerProof(owner),
    );
    return res.devices ?? [];
  }

  async revokeSessionByBrowser(session: StoredWebSession, reason = "browser_logout"): Promise<void> {
    await this.invoke("revoke-session", { ...this.sessionProof(session), reason });
    this.events.emitSession({ sessionId: session.id, type: "revoked", reason });
  }

  async revokeSessionForUser(
    owner: SessionOwner,
    sessionId: string,
    reason = "web_hub_revoked",
  ): Promise<boolean> {
    const res = await this.invoke<{ revoked: boolean }>("revoke-user-session", {
      ...this.ownerProof(owner),
      targetSessionId: sessionId,
      // An older gateway reads the target from sessionId.
      sessionId,
      reason,
    });
    if (res.revoked) {
      this.events.emitSession({ sessionId, type: "revoked", reason });
    }
    return Boolean(res.revoked);
  }

  async revokeAllSessionsForUser(
    owner: SessionOwner,
    reason = "web_hub_revoked_all",
  ): Promise<number> {
    const devices = await this.listDevicesForUser(owner);
    const res = await this.invoke<{ revokedCount: number }>("revoke-all-user-sessions", {
      ...this.ownerProof(owner),
      reason,
    });
    for (const dev of devices) {
      this.events.emitSession({ sessionId: dev.id, type: "revoked", reason });
    }
    return Number(res.revokedCount ?? 0);
  }

  async getAccountHub(session: StoredWebSession): Promise<GradeyAccountHubResponse> {
    const res = await this.invoke<{ hub: GradeyAccountHubResponse }>(
      "get-account-hub",
      this.sessionProof(session),
    );
    return res.hub;
  }

  async updateProfileName(session: StoredWebSession, fullName: string): Promise<GradeyAccountProfile> {
    const res = await this.invoke<{ profile: GradeyAccountProfile }>("update-profile-name", {
      ...this.sessionProof(session),
      fullName,
    });
    return res.profile;
  }

  async updateNotificationPreferences(
    session: StoredWebSession,
    preferences: Partial<GradeyNotificationPreferences>,
  ): Promise<GradeyNotificationPreferences> {
    const res = await this.invoke<{ notificationPreferences: GradeyNotificationPreferences }>(
      "update-notification-preferences",
      {
        ...this.sessionProof(session),
        preferences,
      },
    );
    return res.notificationPreferences;
  }

  async updateLinkedAccountNotifications(
    session: StoredWebSession,
    accountId: string,
    notificationsEnabled: boolean,
  ): Promise<GradeyLinkedAccount> {
    const res = await this.invoke<{ linkedAccount: GradeyLinkedAccount }>(
      "update-linked-account-notifications",
      {
        ...this.sessionProof(session),
        accountId,
        notificationsEnabled,
      },
    );
    return res.linkedAccount;
  }

  async exportUserData(session: StoredWebSession): Promise<Record<string, unknown>> {
    const res = await this.invoke<{ exportPayload: Record<string, unknown> }>(
      "export-user-data",
      this.sessionProof(session),
    );
    return res.exportPayload;
  }
}
