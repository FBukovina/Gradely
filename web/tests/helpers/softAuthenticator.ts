// A software passkey for tests: an ES256 key that answers WebAuthn
// registration and sign-in requests the way a platform authenticator does
// ("none" attestation, user verified). Uses only WebCrypto, so the Deno tests
// of the Supabase gateway can import it too.

type CborValue = number | string | Uint8Array | CborValue[] | Map<number | string, CborValue>;

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function cborHead(major: number, length: number): Uint8Array {
  if (length < 24) return Uint8Array.of((major << 5) | length);
  if (length < 0x100) return Uint8Array.of((major << 5) | 24, length);
  if (length < 0x10000) return Uint8Array.of((major << 5) | 25, length >> 8, length & 0xff);
  return Uint8Array.of((major << 5) | 26, length >>> 24, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff);
}

function cbor(value: CborValue): Uint8Array {
  if (typeof value === "number") {
    return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  }
  if (typeof value === "string") {
    const bytes = new TextEncoder().encode(value);
    return concat(cborHead(3, bytes.length), bytes);
  }
  if (value instanceof Uint8Array) return concat(cborHead(2, value.length), value);
  if (Array.isArray(value)) return concat(cborHead(4, value.length), ...value.map(cbor));
  const entries = [...value.entries()];
  return concat(cborHead(5, entries.length), ...entries.flatMap(([key, item]) => [cbor(key), cbor(item)]));
}

export function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
}

function derInteger(raw: Uint8Array): Uint8Array {
  let start = 0;
  while (start < raw.length - 1 && raw[start] === 0) start += 1;
  const trimmed = raw.slice(start);
  const body = (trimmed[0] ?? 0) & 0x80 ? concat(Uint8Array.of(0), trimmed) : trimmed;
  return concat(Uint8Array.of(0x02, body.length), body);
}

/** WebCrypto signs ECDSA as r||s; WebAuthn wants DER. */
function derSignature(raw: Uint8Array): Uint8Array {
  const r = derInteger(raw.slice(0, 32));
  const s = derInteger(raw.slice(32));
  return concat(Uint8Array.of(0x30, r.length + s.length), r, s);
}

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_BACKUP_ELIGIBLE = 0x08;
const FLAG_BACKED_UP = 0x10;
const FLAG_ATTESTED = 0x40;

export interface SoftRegistrationRequest {
  challenge: string;
  rp: { id?: string };
  user: { id: string };
}

export interface SoftLoginRequest {
  challenge: string;
  rpId?: string;
}

export class SoftAuthenticator {
  readonly credentialId: Uint8Array;
  userHandle: string | null = null;
  counter = 0;

  private constructor(
    private readonly keys: CryptoKeyPair,
    private readonly rpId: string,
    /** Synced passkeys (iCloud Keychain) never count up; others do. */
    private readonly countsUp: boolean,
  ) {
    this.credentialId = crypto.getRandomValues(new Uint8Array(16));
  }

  static async create(rpId: string, options: { countsUp?: boolean } = {}): Promise<SoftAuthenticator> {
    const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ]);
    return new SoftAuthenticator(keys as CryptoKeyPair, rpId, options.countsUp ?? false);
  }

  get id(): string {
    return base64Url(this.credentialId);
  }

  private flags(extra: number): number {
    const synced = this.countsUp ? 0 : FLAG_BACKUP_ELIGIBLE | FLAG_BACKED_UP;
    return FLAG_USER_PRESENT | FLAG_USER_VERIFIED | synced | extra;
  }

  private signCount(): Uint8Array {
    if (this.countsUp) this.counter += 1;
    const n = this.counter;
    return Uint8Array.of(n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
  }

  async register(request: SoftRegistrationRequest, origin: string) {
    const jwk = await crypto.subtle.exportKey("jwk", this.keys.publicKey);
    const coseKey = new Map<number, CborValue>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, fromBase64Url(jwk.x ?? "")],
      [-3, fromBase64Url(jwk.y ?? "")],
    ]);
    const rpIdHash = await sha256(new TextEncoder().encode(request.rp.id ?? this.rpId));
    const authData = concat(
      rpIdHash,
      Uint8Array.of(this.flags(FLAG_ATTESTED)),
      this.signCount(),
      new Uint8Array(16),
      Uint8Array.of(this.credentialId.length >> 8, this.credentialId.length & 0xff),
      this.credentialId,
      cbor(coseKey),
    );
    const clientData = new TextEncoder().encode(
      JSON.stringify({ type: "webauthn.create", challenge: request.challenge, origin, crossOrigin: false }),
    );
    const attestationObject = cbor(
      new Map<string, CborValue>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]),
    );
    this.userHandle = request.user.id;
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: {
        clientDataJSON: base64Url(clientData),
        attestationObject: base64Url(attestationObject),
        transports: ["internal", "hybrid"],
      },
    };
  }

  async login(request: SoftLoginRequest, origin: string, overrides: { challenge?: string } = {}) {
    const rpIdHash = await sha256(new TextEncoder().encode(request.rpId ?? this.rpId));
    const authData = concat(rpIdHash, Uint8Array.of(this.flags(0)), this.signCount());
    const clientData = new TextEncoder().encode(
      JSON.stringify({
        type: "webauthn.get",
        challenge: overrides.challenge ?? request.challenge,
        origin,
        crossOrigin: false,
      }),
    );
    const signed = concat(authData, await sha256(clientData));
    const raw = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.keys.privateKey, signed as BufferSource),
    );
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: {
        clientDataJSON: base64Url(clientData),
        authenticatorData: base64Url(authData),
        signature: base64Url(derSignature(raw)),
        userHandle: this.userHandle ?? undefined,
      },
    };
  }
}
