// ABOUTME: The two-way link between a we were online browser key and an Atmosphere (atproto) account.
// ABOUTME: The browser key signs a link record; the account stores it in its own repo, so each side vouches for the other.

import { ECDSA_SIGN_ALGORITHM, bytesToHex, hexToBytes } from "./restoreRequest";

/**
 * Collection the link record lives in, in the account's own repo. Its record
 * key is the browser key's multibase string, so one account can link many
 * browsers (one record each) and relinking the same browser overwrites.
 */
export const LINK_COLLECTION = "online.wewere.link";

/** The OAuth scope the link page asks for: write link records, nothing else. */
export const LINK_OAUTH_SCOPE = `atproto repo:${LINK_COLLECTION}`;

/** How old a signing request may be before the extension refuses it. */
export const LINK_SIGNATURE_MAX_AGE_MS = 10 * 60_000;

export interface LinkRecord {
  $type: typeof LINK_COLLECTION;
  /** The browser's key as a did:key (P-256). */
  key: string;
  /** The account the browser says it belongs to (did:plc or did:web). */
  account: string;
  createdAt: string;
  /** Hex ECDSA P-256 / SHA-256 signature (IEEE P1363 r||s) over linkSigningMessage. */
  sig: string;
}

export type UnsignedLink = Pick<LinkRecord, "key" | "account" | "createdAt">;

const DID_KEY_PREFIX = "did:key:";
// Multicodec varint for p256-pub (0x1200).
const P256_MULTICODEC = [0x80, 0x24];
const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

// P-256 field prime and curve constant b (a = -3).
const P = BigInt(
  "0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff",
);
const B = BigInt(
  "0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b",
);

/** atproto accounts are did:plc or did:web. */
export function isAccountDid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^did:(plc:[a-z2-7]{24}|web:[a-zA-Z0-9.\-%:]+)$/.test(value)
  );
}

export function linkSigningMessage(link: UnsignedLink): string {
  return ["wwo-atproto-link-v1", link.key, link.account, link.createdAt].join(
    "\n",
  );
}

/** "pk_" + raw uncompressed P-256 hex → did:key:zDn… */
export function publicIdToDidKey(publicId: string): string {
  if (!publicId.startsWith("pk_")) throw new Error("Not a participant key");
  const raw = hexToBytes(publicId.slice(3));
  if (raw.length !== 65 || raw[0] !== 0x04) {
    throw new Error("Expected an uncompressed P-256 public key");
  }
  const x = raw.slice(1, 33);
  const yIsOdd = (raw[64] & 1) === 1;
  const compressed = new Uint8Array(33);
  compressed[0] = yIsOdd ? 0x03 : 0x02;
  compressed.set(x, 1);
  return (
    DID_KEY_PREFIX +
    "z" +
    base58Encode(new Uint8Array([...P256_MULTICODEC, ...compressed]))
  );
}

/** did:key:zDn… → "pk_" + raw uncompressed P-256 hex. */
export function didKeyToPublicId(didKey: string): string {
  if (!didKey.startsWith(DID_KEY_PREFIX + "z")) {
    throw new Error("Not a base58btc did:key");
  }
  const bytes = base58Decode(didKey.slice(DID_KEY_PREFIX.length + 1));
  if (
    bytes.length !== 35 ||
    bytes[0] !== P256_MULTICODEC[0] ||
    bytes[1] !== P256_MULTICODEC[1]
  ) {
    throw new Error("Not a P-256 did:key");
  }
  return "pk_" + bytesToHex(decompressP256(bytes.slice(2)));
}

/** The record key a browser's link record is stored under. */
export function linkRecordKey(didKey: string): string {
  return didKey.slice(DID_KEY_PREFIX.length);
}

export async function signLink(
  privateKey: JsonWebKey,
  link: UnsignedLink,
): Promise<LinkRecord> {
  const key = await crypto.subtle.importKey(
    "jwk",
    privateKey,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    ECDSA_SIGN_ALGORITHM,
    key,
    new TextEncoder().encode(linkSigningMessage(link)),
  );
  return {
    $type: LINK_COLLECTION,
    ...link,
    sig: bytesToHex(new Uint8Array(signature)),
  };
}

/**
 * True when the record's signature is the browser key's, over this exact
 * account. The caller must also have read the record from that account's own
 * repo: that is the account's half of the link.
 */
export async function verifyLinkRecord(
  record: unknown,
  expected: { account: string; key?: string },
): Promise<boolean> {
  if (!isLinkRecord(record)) return false;
  if (record.account !== expected.account) return false;
  if (expected.key !== undefined && record.key !== expected.key) return false;
  try {
    const raw = hexToBytes(didKeyToPublicId(record.key).slice(3));
    const key = await crypto.subtle.importKey(
      "raw",
      raw,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      ECDSA_SIGN_ALGORITHM,
      key,
      hexToBytes(record.sig),
      new TextEncoder().encode(linkSigningMessage(record)),
    );
  } catch {
    return false;
  }
}

export function isLinkRecord(value: unknown): value is LinkRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<LinkRecord>;
  return (
    record.$type === LINK_COLLECTION &&
    typeof record.key === "string" &&
    record.key.startsWith(DID_KEY_PREFIX) &&
    isAccountDid(record.account) &&
    typeof record.createdAt === "string" &&
    typeof record.sig === "string"
  );
}

function decompressP256(compressed: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    compressed.length !== 33 ||
    (compressed[0] !== 2 && compressed[0] !== 3)
  ) {
    throw new Error("Expected a compressed P-256 point");
  }
  const x = bytesToBigInt(compressed.slice(1));
  const ySquared = (modPow(x, 3n, P) - 3n * x + B) % P;
  let y = modPow((ySquared + P) % P, (P + 1n) / 4n, P);
  if ((y & 1n) !== BigInt(compressed[0] & 1)) y = P - y;
  if (modPow(y, 2n, P) !== (ySquared + P) % P) {
    throw new Error("Point is not on P-256");
  }
  const out = new Uint8Array(65);
  out[0] = 0x04;
  out.set(compressed.slice(1), 1);
  out.set(bigIntToBytes(y, 32), 33);
  return out;
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let b = ((base % modulus) + modulus) % modulus;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    b = (b * b) % modulus;
    e >>= 1n;
  }
  return result;
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  return BigInt("0x" + (bytesToHex(bytes) || "0"));
}

function bigIntToBytes(value: bigint, length: number): Uint8Array {
  return hexToBytes(value.toString(16).padStart(length * 2, "0"));
}

function base58Encode(bytes: Uint8Array): string {
  let value = bytesToBigInt(bytes);
  let out = "";
  while (value > 0n) {
    out = BASE58_ALPHABET[Number(value % 58n)] + out;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    out = "1" + out;
  }
  return out;
}

function base58Decode(text: string): Uint8Array {
  let value = 0n;
  for (const char of text) {
    const digit = BASE58_ALPHABET.indexOf(char);
    if (digit < 0) throw new Error("Invalid base58 character");
    value = value * 58n + BigInt(digit);
  }
  let hex = value === 0n ? "" : value.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const leadingZeros = text.length - text.replace(/^1+/, "").length;
  return new Uint8Array([
    ...new Array<number>(leadingZeros).fill(0),
    ...hexToBytes(hex),
  ]);
}
