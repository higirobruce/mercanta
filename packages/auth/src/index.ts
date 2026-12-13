import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, scryptSync, sign, timingSafeEqual, verify } from "node:crypto";

/**
 * Offline cashier authentication primitives (ADR 004).
 * Deviation from the ADR text: scrypt (Node built-in, memory-hard) instead of Argon2id, to avoid a native dependency in the till.
 * The hash record carries its parameters, so the algorithm can be replaced later without invalidating the format.
 */
export interface PinHash { algo: "scrypt"; salt: string; hash: string; N: number; r: number; p: number }
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 } as const;

export function hashPin(pin: string, salt = randomBytes(16).toString("hex")): PinHash {
  if (!/^\d{4,8}$/.test(pin)) throw new Error("PIN must be 4 to 8 digits");
  const h = scryptSync(pin, Buffer.from(salt, "hex"), SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return { algo: "scrypt", salt, hash: h.toString("hex"), N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p };
}

export function verifyPin(pin: string, rec: PinHash): boolean {
  if (rec.algo !== "scrypt" || !/^\d{4,8}$/.test(pin)) return false;
  const h = scryptSync(pin, Buffer.from(rec.salt, "hex"), SCRYPT.keylen, { N: rec.N, r: rec.r, p: rec.p });
  const want = Buffer.from(rec.hash, "hex");
  return h.length === want.length && timingSafeEqual(h, want);
}

export type Role = "cashier" | "supervisor" | "manager";
export const roleRank: Record<Role, number> = { cashier: 1, supervisor: 2, manager: 3 };

export interface BundleCashier { id: string; name: string; role: Role; active: boolean; pin: PinHash }
export interface CredentialBundle {
  tillId: string;
  issuedAt: string;
  /** After this instant the till refuses logins (except see policy in the agent). Default = the operational window. */
  validUntil: string;
  cashiers: BundleCashier[];
}
export interface SignedBundle { bundle: CredentialBundle; version: string; signature: string; publicKey: string }

export function generateSigningKey(): { privateKeyPem: string; publicKeyPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString() };
}

/** Canonical JSON: keys sorted, so signer and verifier hash identical bytes. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

/** The credential version recorded on every sale: identifies the cashier set (not the validity dates), so it is stable across refreshes with no changes. */
export function bundleVersion(b: CredentialBundle): string {
  return createHash("sha256").update(canonical(b.cashiers)).digest("hex").slice(0, 12);
}

export function signBundle(bundle: CredentialBundle, privateKeyPem: string): SignedBundle {
  const sig = sign(null, Buffer.from(canonical(bundle)), createPrivateKey(privateKeyPem)).toString("base64");
  const publicKey = createPublicKey(createPrivateKey(privateKeyPem)).export({ type: "spki", format: "pem" }).toString();
  return { bundle, version: bundleVersion(bundle), signature: sig, publicKey };
}

export function verifyBundle(s: SignedBundle, pinnedPublicKeyPem: string): boolean {
  try {
    return verify(null, Buffer.from(canonical(s.bundle)), createPublicKey(pinnedPublicKeyPem), Buffer.from(s.signature, "base64")) && bundleVersion(s.bundle) === s.version;
  } catch { return false; }
}

/** Lockout policy (ADR 004): 5 consecutive failures lock the user for 15 minutes; a manager PIN can clear it. */
export const LOCKOUT = { maxFailures: 5, lockMs: 15 * 60_000 } as const;
export interface LockState { failures: number; lockedUntilMs: number | null }
export function afterFailure(s: LockState, nowMs: number): LockState {
  const failures = s.failures + 1;
  return failures >= LOCKOUT.maxFailures ? { failures: 0, lockedUntilMs: nowMs + LOCKOUT.lockMs } : { failures, lockedUntilMs: s.lockedUntilMs };
}
export function isLocked(s: LockState, nowMs: number): boolean { return s.lockedUntilMs !== null && nowMs < s.lockedUntilMs; }
