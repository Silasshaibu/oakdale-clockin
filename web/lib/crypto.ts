// Port of the desktop crypto.rs: Ed25519 gate QR codes (SCQ1), salted PIN hashes,
// record HMACs. Server-side only (uses node:crypto).

import { createHmac, createHash, createPrivateKey, createPublicKey, randomBytes, sign, timingSafeEqual, verify } from "node:crypto";

export const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export function unhex(s: string): Buffer | null {
  return s.length % 2 === 0 && /^[0-9a-fA-F]*$/.test(s) ? Buffer.from(s, "hex") : null;
}

export const sha256Hex = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");

export const hmacSha256 = (key: Uint8Array, data: Uint8Array | string) => createHmac("sha256", key).update(data).digest();

/** Comparison that takes the same time whether the first or last byte differs. */
export function sameBytes(a: Uint8Array | string, b: Uint8Array | string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// ---------------------------------------------------------------- PINs

export const PIN_ROUNDS = 4000;

export const newSalt = () => randomBytes(16).toString("hex");

export const pinFormatOk = (pin: string) => /^[0-9]{4,6}$/.test(pin);

/** Iterated HMAC-SHA256 keyed by the salt; same as crypto.rs and private.hash_pin. */
export function hashPin(pin: string, saltHex: string): string {
  const salt = unhex(saltHex) ?? Buffer.alloc(0);
  let h = hmacSha256(salt, Buffer.from(pin, "utf8"));
  for (let i = 0; i < PIN_ROUNDS; i++) h = hmacSha256(salt, h);
  return h.toString("hex");
}

export const verifyPin = (pin: string, saltHex: string, hashHex: string) =>
  pinFormatOk(pin) && sameBytes(hashPin(pin, saltHex), hashHex);

// ---------------------------------------------------------------- device HMAC secret

/** Per-device record key, derived (never stored): HMAC(master, "device:<uuid>:<version>"). */
export function deviceSecretHex(masterHex: string, deviceUuid: string, keyVersion: number): string {
  const master = unhex(masterHex);
  if (!master || master.length < 32) throw new Error("HMAC_MASTER_SECRET must be at least 64 hex characters");
  return hmacSha256(master, `device:${deviceUuid}:${keyVersion}`).toString("hex");
}

// ---------------------------------------------------------------- gate QR (Ed25519)

export const QR_PREFIX = "SCQ1";

export interface QrPayload {
  v: number;
  school_id: number;
  gate_id: string;
  issued_at: number;
  qr_id: number;
}

export type QrError = "NotOurs" | "BadSignature" | "UnsupportedVersion" | "WrongSchool" | "Revoked";

export const QR_ERROR_MESSAGES: Record<QrError, string> = {
  NotOurs: "This is not a school gate QR code.",
  BadSignature: "This QR code is fake or damaged (signature does not match).",
  UnsupportedVersion: "This QR code was made by a newer version. Update the app.",
  WrongSchool: "This QR code belongs to another school.",
  Revoked: "This QR code has been replaced. Scan the new poster at the gate.",
};

// DER wrappers that turn a raw 32-byte Ed25519 seed / public key into node KeyObjects.
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

const privateKeyFromSeed = (seed: Uint8Array) =>
  createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seed)]), format: "der", type: "pkcs8" });

const publicKeyFromRaw = (raw: Uint8Array) =>
  createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(raw)]), format: "der", type: "spki" });

export const newSigningSeed = () => randomBytes(32);

export function publicKeyHex(seed: Uint8Array): string {
  const der = createPublicKey(privateKeyFromSeed(seed)).export({ format: "der", type: "spki" });
  return der.subarray(SPKI_PREFIX.length).toString("hex");
}

/** `SCQ1.<base64url(json)>.<base64url(ed25519 signature over the json)>` */
export function signQr(seed: Uint8Array, payload: QrPayload): string {
  const json = Buffer.from(
    JSON.stringify({ v: payload.v, school_id: payload.school_id, gate_id: payload.gate_id, issued_at: payload.issued_at, qr_id: payload.qr_id }),
  );
  const sig = sign(null, json, privateKeyFromSeed(seed));
  return `${QR_PREFIX}.${json.toString("base64url")}.${sig.toString("base64url")}`;
}

export function verifyQr(
  publicKeyHexStr: string,
  text: string,
  schoolId: number,
  revoked: number[],
): { ok: true; payload: QrPayload } | { ok: false; error: QrError } {
  const parts = text.trim().split(".");
  if (parts.length !== 3 || parts[0] !== QR_PREFIX) return { ok: false, error: "NotOurs" };
  const json = Buffer.from(parts[1], "base64url");
  const sig = Buffer.from(parts[2], "base64url");
  const key = unhex(publicKeyHexStr);
  if (sig.length !== 64 || !key || key.length !== 32) return { ok: false, error: "BadSignature" };
  let good = false;
  try {
    good = verify(null, json, publicKeyFromRaw(key), sig);
  } catch {
    good = false;
  }
  if (!good) return { ok: false, error: "BadSignature" };
  let payload: QrPayload;
  try {
    payload = JSON.parse(json.toString("utf8"));
  } catch {
    return { ok: false, error: "NotOurs" };
  }
  if (payload.v !== 1) return { ok: false, error: "UnsupportedVersion" };
  if (payload.school_id !== schoolId) return { ok: false, error: "WrongSchool" };
  if (revoked.includes(payload.qr_id)) return { ok: false, error: "Revoked" };
  return { ok: true, payload };
}
