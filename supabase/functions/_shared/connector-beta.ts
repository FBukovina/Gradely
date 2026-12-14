import { Buffer } from "node:buffer";

// Apple's public Root CA G3, https://www.apple.com/certificateauthority/AppleRootCA-G3.cer
const root = "MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBSb290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtfTjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySrMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gAMGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM6BgD56KyKA==";
const bundle = "com.bukovinafilip.BakalariMarks";
const betaLifetime = 90 * 86_400_000;

export function eligibleTransaction(
  tx: { receiptType?: string; applicationVersion?: string; receiptCreationDate?: number; bundleId?: string },
  now: number,
): boolean {
  const date = tx.receiptCreationDate;
  return tx.bundleId === bundle && tx.receiptType === "Sandbox" &&
    (tx.applicationVersion === "7" || tx.applicationVersion === "2.11") &&
    typeof date === "number" && date >= now - betaLifetime && date <= now + 300_000;
}

// The app never decides server eligibility. Verify the signed StoreKit transaction
// against the pinned Apple root. Discard the JWS, retaining only this session flag.
export async function testFlightApproval(proof: unknown, now: number): Promise<boolean> {
  if (typeof proof !== "string" || proof.length > 16_384 || proof.split(".").length !== 3) return false;
  try {
    const { SignedDataVerifier, Environment } = await import("npm:@apple/app-store-server-library@3.1.0");
    const verifier = new SignedDataVerifier([Buffer.from(root, "base64")], false, Environment.SANDBOX, bundle);
    return eligibleTransaction(await verifier.verifyAndDecodeAppTransaction(proof), now);
  } catch {
    // Includes certificates for Xcode, another app, and unsigned client claims.
    return false;
  }
}
