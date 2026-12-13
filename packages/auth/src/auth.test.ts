import { describe, expect, it } from "vitest";
import { afterFailure, bundleVersion, generateSigningKey, hashPin, isLocked, signBundle, verifyBundle, verifyPin, type CredentialBundle } from "./index.js";

const mk = (pin: string): CredentialBundle => ({ tillId: "t", issuedAt: "2026-12-13T10:00:00Z", validUntil: "2026-12-16T10:00:00Z", cashiers: [{ id: "c1", name: "Alice", role: "cashier", active: true, pin: hashPin(pin, "00".repeat(16)) }] });

describe("pin", () => {
  it("verifies the right PIN only, with per-user salt", () => {
    const h = hashPin("1234");
    expect(verifyPin("1234", h)).toBe(true);
    expect(verifyPin("1235", h)).toBe(false);
    expect(hashPin("1234").hash).not.toBe(h.hash);
    expect(() => hashPin("12")).toThrow();
    expect(verifyPin("abcd", h)).toBe(false);
  });
});
describe("bundle", () => {
  const k = generateSigningKey();
  it("verifies against the pinned key, and rejects tampering or another key", () => {
    const s = signBundle(mk("1234"), k.privateKeyPem);
    expect(verifyBundle(s, k.publicKeyPem)).toBe(true);
    const t = structuredClone(s); t.bundle.cashiers[0]!.role = "manager";
    expect(verifyBundle(t, k.publicKeyPem)).toBe(false);
    expect(verifyBundle(s, generateSigningKey().publicKeyPem)).toBe(false);
  });
  it("version ignores validity dates but changes when a credential changes", () => {
    const a = mk("1234"); const b = { ...mk("1234"), issuedAt: "2027-01-01T00:00:00Z" };
    expect(bundleVersion(a)).toBe(bundleVersion(b));
    expect(bundleVersion(a)).not.toBe(bundleVersion(mk("9999")));
  });
});
describe("lockout", () => {
  it("locks after 5 failures for 15 minutes", () => {
    let s = { failures: 0, lockedUntilMs: null as number | null };
    for (let i = 0; i < 4; i++) s = afterFailure(s, 0);
    expect(isLocked(s, 1)).toBe(false);
    s = afterFailure(s, 1000);
    expect(isLocked(s, 1001)).toBe(true);
    expect(isLocked(s, 1000 + 15 * 60_000)).toBe(false);
  });
});
