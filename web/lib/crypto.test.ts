// Ported from the desktop crypto.rs tests.
import { describe, expect, it } from "vitest";
import { deviceSecretHex, hashPin, newSalt, newSigningSeed, pinFormatOk, publicKeyHex, signQr, verifyPin, verifyQr, type QrPayload } from "./crypto";

const payload = (): QrPayload => ({ v: 1, school_id: 1, gate_id: "MAIN", issued_at: 1_700_000_000, qr_id: 3 });

describe("gate QR", () => {
  it("a QR signed by the school verifies", () => {
    const seed = newSigningSeed();
    expect(verifyQr(publicKeyHex(seed), signQr(seed, payload()), 1, [])).toEqual({ ok: true, payload: payload() });
  });
  it("forged, foreign, other-school and revoked QRs are rejected", () => {
    const seed = newSigningSeed();
    const pk = publicKeyHex(seed);
    const forged = signQr(newSigningSeed(), { ...payload(), qr_id: 999 });
    expect(verifyQr(pk, forged, 1, [])).toEqual({ ok: false, error: "BadSignature" });
    expect(verifyQr(pk, "https://example.com", 1, [])).toEqual({ ok: false, error: "NotOurs" });
    const text = signQr(seed, payload());
    expect(verifyQr(pk, text, 2, [])).toEqual({ ok: false, error: "WrongSchool" });
    expect(verifyQr(pk, text, 1, [3])).toEqual({ ok: false, error: "Revoked" });
  });
  it("an edited payload is rejected", () => {
    const seed = newSigningSeed();
    const [prefix, , sig] = signQr(seed, payload()).split(".");
    const edited = `${prefix}.${Buffer.from(JSON.stringify({ ...payload(), gate_id: "BACK" })).toString("base64url")}.${sig}`;
    expect(verifyQr(publicKeyHex(seed), edited, 1, [])).toEqual({ ok: false, error: "BadSignature" });
  });
});

describe("PINs and device keys", () => {
  it("PIN verification", () => {
    const salt = newSalt();
    const hash = hashPin("4821", salt);
    expect(verifyPin("4821", salt, hash)).toBe(true);
    expect(verifyPin("4822", salt, hash)).toBe(false);
    expect(verifyPin("4821", newSalt(), hash)).toBe(false);
    expect(verifyPin("12", salt, hashPin("12", salt))).toBe(false);
    expect(pinFormatOk("123456") && !pinFormatOk("1234567") && !pinFormatOk("12a4")).toBe(true);
  });
  it("device secrets differ per phone and per key version", () => {
    const master = "11".repeat(32);
    const a = deviceSecretHex(master, "dev-1", 1);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(deviceSecretHex(master, "dev-1", 2)).not.toBe(a);
    expect(deviceSecretHex(master, "dev-2", 1)).not.toBe(a);
    expect(() => deviceSecretHex("short", "dev-1", 1)).toThrow();
  });
});
