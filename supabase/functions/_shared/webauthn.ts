// Passkey (WebAuthn) checks for Gradey for Web. The gateway, not the web
// server, verifies every passkey signature, so the gateway secret alone can
// never wake a sleeping browser session.
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "npm:@simplewebauthn/server@14.2.0";

/** A started registration or sign-in has this long to come back. */
export const PASSKEY_CHALLENGE_TTL_MS = 2 * 60 * 1000;
/** A passkey that is not used for this long can no longer wake its session. */
export const PASSKEY_IDLE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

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

export interface VerifiedPasskeyRegistration {
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string[];
  deviceType: string;
  backedUp: boolean;
}

/** Reads the relying party from WEB_PASSKEY_RP_ID and WEB_PASSKEY_ORIGINS. */
export function passkeyRelyingPartyFromEnv(
  read: (name: string) => string | undefined,
): PasskeyRelyingParty | null {
  const rpID = (read("WEB_PASSKEY_RP_ID") ?? "").trim().toLowerCase();
  const origins = (read("WEB_PASSKEY_ORIGINS") ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter((origin) => origin.startsWith("https://") || origin.startsWith("http://localhost"));
  if (!rpID || origins.length === 0) return null;
  return { rpID, origins };
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** A fresh WebAuthn user handle: random, so it says nothing about the student. */
export function newWebAuthnUserId(): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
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

/** The credential id a sign-in response names, or null when it is not one. */
export function credentialIdOf(response: unknown): string | null {
  if (!response || typeof response !== "object") return null;
  const id = (response as Record<string, unknown>).id;
  return isCredentialId(id) ? id : null;
}

/** The user handle a sign-in response carries, if any. */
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
    userID: base64UrlDecode(input.webauthnUserId),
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
): Promise<VerifiedPasskeyRegistration | null> {
  if (!input.response || typeof input.response !== "object") return null;
  try {
    const result = await verifyRegistrationResponse({
      // deno-lint-ignore no-explicit-any
      response: input.response as any,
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
      publicKey: base64UrlEncode(info.credential.publicKey),
      counter: info.credential.counter,
      transports: cleanTransports(info.credential.transports ?? responseTransports),
      deviceType: info.credentialDeviceType,
      backedUp: info.credentialBackedUp,
    };
  } catch {
    return null;
  }
}

/** With `allow`, only those passkeys are offered (the app knows its user). */
export async function passkeyLoginOptions(
  rp: PasskeyRelyingParty,
  allow: StoredPasskeyCredential[] = [],
) {
  return await generateAuthenticationOptions({
    rpID: rp.rpID,
    timeout: PASSKEY_CHALLENGE_TTL_MS,
    userVerification: "required",
    ...(allow.length > 0
      ? {
        allowCredentials: allow.map((credential) => ({
          id: credential.id,
          // deno-lint-ignore no-explicit-any
          transports: credential.transports as any,
        })),
      }
      : {}),
  });
}

export async function verifyPasskeyLogin(
  rp: PasskeyRelyingParty,
  input: { response: unknown; expectedChallenge: string; credential: StoredPasskeyCredential },
): Promise<{ newCounter: number; backedUp: boolean } | null> {
  if (!input.response || typeof input.response !== "object") return null;
  try {
    const result = await verifyAuthenticationResponse({
      // deno-lint-ignore no-explicit-any
      response: input.response as any,
      expectedChallenge: input.expectedChallenge,
      expectedOrigin: rp.origins,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
      credential: {
        id: input.credential.id,
        publicKey: base64UrlDecode(input.credential.publicKey),
        counter: input.credential.counter,
        // deno-lint-ignore no-explicit-any
        transports: input.credential.transports as any,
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
