import { SoftAuthenticator } from "../../../web/tests/helpers/softAuthenticator.ts";
import {
  credentialIdOf,
  newWebAuthnUserId,
  passkeyLoginOptions,
  passkeyRegistrationOptions,
  passkeyRelyingPartyFromEnv,
  userHandleOf,
  verifyPasskeyLogin,
  verifyPasskeyRegistration,
} from "./webauthn.ts";

const RP = { rpID: "gradey.openside.tech", origins: ["https://gradey.openside.tech"] };
const ORIGIN = "https://gradey.openside.tech";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function registered(countsUp = false) {
  const authenticator = await SoftAuthenticator.create(RP.rpID, { countsUp });
  const webauthnUserId = newWebAuthnUserId();
  const options = await passkeyRegistrationOptions(RP, {
    webauthnUserId,
    userName: "Filip · Safari na Macu",
    userDisplayName: "Filip",
    exclude: [],
  });
  const verified = await verifyPasskeyRegistration(RP, {
    response: await authenticator.register(options, ORIGIN),
    expectedChallenge: options.challenge,
  });
  assert(verified, "registration should verify");
  return { authenticator, verified, webauthnUserId, options };
}

Deno.test("registration asks for a discoverable, user-verified passkey with a random handle", async () => {
  const { options, verified, authenticator, webauthnUserId } = await registered();
  assert(options.authenticatorSelection?.residentKey === "required", "resident key");
  assert(options.authenticatorSelection?.userVerification === "required", "user verification");
  assert(options.attestation === "none", "no attestation");
  assert(options.user.id === webauthnUserId, "user handle is the random id");
  assert(verified.credentialId === authenticator.id, "credential id");
  assert(verified.backedUp, "synced passkey is backed up");
  assert(verified.transports.includes("internal"), "transports kept");
});

Deno.test("sign-in verifies against the stored public key", async () => {
  const { authenticator, verified } = await registered(true);
  const options = await passkeyLoginOptions(RP);
  assert(options.userVerification === "required", "user verification");
  const response = await authenticator.login(options, ORIGIN);
  assert(credentialIdOf(response) === authenticator.id, "credential id from response");
  assert(userHandleOf(response) === authenticator.userHandle, "user handle from response");
  const result = await verifyPasskeyLogin(RP, {
    response,
    expectedChallenge: options.challenge,
    credential: { id: verified.credentialId, publicKey: verified.publicKey, counter: verified.counter, transports: [] },
  });
  assert(result?.newCounter === 2, "counter moved on");
});

Deno.test("sign-in fails for another challenge, origin, key or an old counter", async () => {
  const { authenticator, verified } = await registered(true);
  const stranger = await registered();
  const options = await passkeyLoginOptions(RP);
  const credential = { id: verified.credentialId, publicKey: verified.publicKey, counter: verified.counter, transports: [] };

  const otherChallenge = await authenticator.login(options, ORIGIN, { challenge: "c29tZXRoaW5nLWVsc2U" });
  assert(!(await verifyPasskeyLogin(RP, { response: otherChallenge, expectedChallenge: options.challenge, credential })), "other challenge");

  const phishing = await authenticator.login(options, "https://gradey-login.example");
  assert(!(await verifyPasskeyLogin(RP, { response: phishing, expectedChallenge: options.challenge, credential })), "other origin");

  const forged = await stranger.authenticator.login(options, ORIGIN);
  assert(!(await verifyPasskeyLogin(RP, { response: forged, expectedChallenge: options.challenge, credential })), "other key");

  const replayed = await authenticator.login(options, ORIGIN);
  assert(!(await verifyPasskeyLogin(RP, {
    response: replayed,
    expectedChallenge: options.challenge,
    credential: { ...credential, counter: 50 },
  })), "counter went back");

  assert(!(await verifyPasskeyLogin(RP, { response: "nonsense", expectedChallenge: options.challenge, credential })), "garbage");
  assert(credentialIdOf({ id: "../../etc" }) === null, "odd credential id");
});

Deno.test("registration fails for a response to another challenge", async () => {
  const authenticator = await SoftAuthenticator.create(RP.rpID);
  const options = await passkeyRegistrationOptions(RP, {
    webauthnUserId: newWebAuthnUserId(),
    userName: "Filip",
    userDisplayName: "Filip",
    exclude: [],
  });
  const response = await authenticator.register(options, ORIGIN);
  assert(!(await verifyPasskeyRegistration(RP, { response, expectedChallenge: "b3RoZXI" })), "other challenge");
});

Deno.test("relying party comes from the env and needs https origins", () => {
  const env = (values: Record<string, string>) => (name: string) => values[name];
  assert(passkeyRelyingPartyFromEnv(env({})) === null, "unset");
  const rp = passkeyRelyingPartyFromEnv(env({
    WEB_PASSKEY_RP_ID: "Gradey.Openside.Tech",
    WEB_PASSKEY_ORIGINS: "https://gradey.openside.tech/, http://evil.example",
  }));
  assert(rp?.rpID === "gradey.openside.tech", "rp id lowercased");
  assert(rp?.origins.length === 1 && rp.origins[0] === "https://gradey.openside.tech", "only https origins");
});
