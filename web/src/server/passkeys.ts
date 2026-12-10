// Passkey (WebAuthn) checks for the stores that keep sessions themselves
// (SQLite for tests and self-hosting). In production the Supabase gateway does
// the same checks in supabase/functions/_shared/webauthn.ts; keep the two in
// step.
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { randomBytes } from "node:crypto";

/** A started registration or sign-in has this long to come back. */
export const PASSKEY_CHALLENGE_TTL_MS = 2 * 60 * 1000;
/** A passkey that is not used for this long can no longer wake its session. */
export const PASSKEY_IDLE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/** Passkeys one person can keep (one per passkey manager is the usual). */
export const MAX_PASSKEYS_PER_USER = 10;

export interface PasskeyRelyingParty {
  rpID: string;
  origins: string[];
}

export interface StoredPasskeyCredential {
  id: string;
  publicKey: string;
  counter: number;
  transports: string[];
}

/** The relying party for a site served from these origins (the first one names it). */
export function passkeyRelyingPartyFromOrigins(origins: string[]): PasskeyRelyingParty | null {
  const clean = origins
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter((origin) => origin.startsWith("https://") || origin.startsWith("http://localhost"));
  const first = clean[0];
  if (!first) return null;
  return { rpID: new URL(first).hostname.toLowerCase(), origins: clean };
}

export function newWebAuthnUserId(): string {
  return randomBytes(32).toString("base64url");
}

const TRANSPORTS = new Set(["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"]);

function cleanTransports(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && TRANSPORTS.has(item));
}

function isCredentialId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1024 &&
    /^[A-Za-z0-9_-]+$/.test(value);
}

export function credentialIdOf(response: unknown): string | null {
  if (!response || typeof response !== "object") return null;
  const id = (response as Record<string, unknown>).id;
  return isCredentialId(id) ? id : null;
}

export function userHandleOf(response: unknown): string | null {
  if (!response || typeof response !== "object") return null;
  const inner = (response as Record<string, unknown>).response;
  if (!inner || typeof inner !== "object") return null;
  const handle = (inner as Record<string, unknown>).userHandle;
  return typeof handle === "string" && handle.length > 0 ? handle : null;
}

export async function passkeyRegistrationOptions(
  rp: PasskeyRelyingParty,
  input: {
    webauthnUserId: string;
    userName: string;
    userDisplayName: string;
    exclude: StoredPasskeyCredential[];
  },
) {
  return await generateRegistrationOptions({
    rpName: "Gradey",
    rpID: rp.rpID,
    userID: new Uint8Array(Buffer.from(input.webauthnUserId, "base64url")),
    userName: input.userName.slice(0, 64),
    userDisplayName: input.userDisplayName.slice(0, 64),
    attestationType: "none",
    timeout: PASSKEY_CHALLENGE_TTL_MS,
    excludeCredentials: input.exclude.map((credential) => ({
      id: credential.id,
      transports: credential.transports,
    })),
    authenticatorSelection: {
      residentKey: "required",
      requireResidentKey: true,
      userVerification: "required",
    },
  });
}

export async function verifyPasskeyRegistration(
  rp: PasskeyRelyingParty,
  input: { response: unknown; expectedChallenge: string },
) {
  if (!input.response || typeof input.response !== "object") return null;
  try {
    const result = await verifyRegistrationResponse({
      response: input.response as Parameters<typeof verifyRegistrationResponse>[0]["response"],
      expectedChallenge: input.expectedChallenge,
      expectedOrigin: rp.origins,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
    });
    if (!result.verified) return null;
    const info = result.registrationInfo;
    if (!isCredentialId(info.credential.id)) return null;
    const responseTransports = (input.response as { response?: { transports?: unknown } })
      .response?.transports;
    return {
      credentialId: info.credential.id,
      publicKey: Buffer.from(info.credential.publicKey).toString("base64url"),
      counter: info.credential.counter,
      transports: cleanTransports(info.credential.transports ?? responseTransports),
      deviceType: info.credentialDeviceType as string,
      backedUp: info.credentialBackedUp,
    };
  } catch {
    return null;
  }
}

export async function passkeyLoginOptions(rp: PasskeyRelyingParty) {
  return await generateAuthenticationOptions({
    rpID: rp.rpID,
    timeout: PASSKEY_CHALLENGE_TTL_MS,
    userVerification: "required",
  });
}

export async function verifyPasskeyLogin(
  rp: PasskeyRelyingParty,
  input: { response: unknown; expectedChallenge: string; credential: StoredPasskeyCredential },
): Promise<{ newCounter: number; backedUp: boolean } | null> {
  if (!input.response || typeof input.response !== "object") return null;
  try {
    const result = await verifyAuthenticationResponse({
      response: input.response as Parameters<typeof verifyAuthenticationResponse>[0]["response"],
      expectedChallenge: input.expectedChallenge,
      expectedOrigin: rp.origins,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
      credential: {
        id: input.credential.id,
        publicKey: new Uint8Array(Buffer.from(input.credential.publicKey, "base64url")),
        counter: input.credential.counter,
        transports: input.credential.transports as never,
      },
    });
    if (!result.verified) return null;
    return {
      newCounter: result.authenticationInfo.newCounter,
      backedUp: result.authenticationInfo.credentialBackedUp,
    };
  } catch {
    return null;
  }
}
