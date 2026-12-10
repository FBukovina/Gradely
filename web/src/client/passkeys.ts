// Passkey sign-in for Gradey for Web: the browser half of the WebAuthn
// ceremonies the server starts and checks.
import {
  browserSupportsWebAuthn,
  sendSignal,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { ApiError, webApi } from "./api.ts";
import type { WebPasskey, WebSessionSummary } from "../shared/types.ts";

export function passkeysSupported(): boolean {
  try {
    return browserSupportsWebAuthn();
  } catch {
    return false;
  }
}

/** The person closed the system passkey sheet or it timed out: not an error to show. */
export function passkeyCancelled(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const cause = (error as { cause?: unknown }).cause;
  const causeName = cause instanceof Error ? cause.name : "";
  const code = (error as { code?: string }).code;
  return (
    error.name === "NotAllowedError" ||
    error.name === "AbortError" ||
    causeName === "NotAllowedError" ||
    causeName === "AbortError" ||
    code === "ERROR_CEREMONY_ABORTED"
  );
}

/** The authenticator already holds a passkey for this browser. */
export function passkeyAlreadySaved(error: unknown): boolean {
  return (
    (error as { code?: string } | null)?.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED" ||
    (error instanceof ApiError && error.code === "passkey_exists")
  );
}

/** Asks the passkey manager to drop a passkey the server no longer accepts. */
export async function forgetPasskeyCredential(credentialId: string | null | undefined): Promise<void> {
  if (!credentialId) return;
  try {
    await sendSignal({ signalName: "unknownCredential", rpID: window.location.hostname, credentialID: credentialId });
  } catch {
    // Older browsers lack the Signal API; the dead passkey then just stays listed.
  }
}

export async function createPasskey(): Promise<WebPasskey> {
  const { challengeId, options } = await webApi.startPasskeyRegistration();
  const response = await startRegistration({
    optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON,
  });
  return await webApi.finishPasskeyRegistration(challengeId, response);
}

export class PasskeySignInError extends Error {
  constructor(
    public readonly code: string,
    public readonly credentialId: string | null,
  ) {
    super(code);
  }
}

export async function signInWithPasskey(): Promise<WebSessionSummary> {
  const { challengeId, options } = await webApi.startPasskeyLogin();
  const response = await startAuthentication({
    optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON,
  });
  try {
    const res = await webApi.finishPasskeyLogin(challengeId, response);
    return res.session;
  } catch (error) {
    const code = error instanceof ApiError ? error.code ?? "" : "";
    // Only a passkey the server doesn't know will never sign in again. Every
    // other answer (nothing waiting yet, school signed out) leaves it alone:
    // the same synced passkey signs in to the app and other browsers.
    if (code === "passkey_unknown") {
      void forgetPasskeyCredential(response.id);
    }
    throw new PasskeySignInError(code || "passkey_failed", response.id);
  }
}
