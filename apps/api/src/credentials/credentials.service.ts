import { Inject, Injectable } from "@nestjs/common";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { generateSigningKey, hashPin, signBundle, type BundleCashier, type Role, type SignedBundle } from "@mercanta/auth";
import { uuidv7 } from "@mercanta/domain";
import { PrismaService } from "../prisma.service.js";

const BUNDLE_VALIDITY_MS = 72 * 3_600_000; // = the operational window (ADR 004/007)

/** Signing key: from BUNDLE_SIGNING_KEY (PEM), else a key file created on first use (dev). Tills pin the public key on first contact. */
function loadSigningKey(): string {
  if (process.env.BUNDLE_SIGNING_KEY) return process.env.BUNDLE_SIGNING_KEY;
  const file = process.env.BUNDLE_SIGNING_KEY_FILE ?? ".data/bundle-signing-key.pem";
  if (existsSync(file)) return readFileSync(file, "utf8");
  mkdirSync(dirname(file), { recursive: true });
  const { privateKeyPem } = generateSigningKey();
  writeFileSync(file, privateKeyPem, { mode: 0o600 });
  return privateKeyPem;
}

@Injectable()
export class CredentialsService {
  private key: string | null = null;
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  private get privateKey() { return (this.key ??= loadSigningKey()); }

  async bundleFor(till: { id: string; companyId: string; branchId: string }, now = new Date()): Promise<SignedBundle> {
    const rows = await this.prisma.cashier.findMany({ where: { companyId: till.companyId, branchId: till.branchId }, orderBy: { id: "asc" } });
    const cashiers: BundleCashier[] = rows.map((c) => ({ id: c.id, name: c.name, role: c.role as Role, active: c.active, pin: c.pinHash as never }));
    return signBundle({ tillId: till.id, issuedAt: now.toISOString(), validUntil: new Date(now.getTime() + BUNDLE_VALIDITY_MS).toISOString(), cashiers }, this.privateKey);
  }

  async create(scope: { tenantId: string; companyId: string; branchId: string }, input: { name: string; role: Role; pin: string }) {
    const c = await this.prisma.cashier.create({ data: { id: uuidv7(), ...scope, name: input.name, role: input.role, pinHash: { ...hashPin(input.pin) } } });
    return { id: c.id, name: c.name, role: c.role, active: c.active, version: c.version };
  }
  async setPin(id: string, pin: string) {
    const c = await this.prisma.cashier.update({ where: { id }, data: { pinHash: { ...hashPin(pin) }, version: { increment: 1 } } });
    return { id: c.id, version: c.version };
  }
  /** Revocation takes effect at a till on its next sync; sales made after revokedAt are flagged when they sync. */
  async revoke(id: string, at = new Date()) {
    const c = await this.prisma.cashier.update({ where: { id }, data: { active: false, revokedAt: at, version: { increment: 1 } } });
    return { id: c.id, active: c.active, revokedAt: c.revokedAt, version: c.version };
  }
  async list(companyId: string) {
    return (await this.prisma.cashier.findMany({ where: { companyId }, orderBy: { name: "asc" } })).map((c) => ({ id: c.id, name: c.name, role: c.role, active: c.active, version: c.version, revokedAt: c.revokedAt }));
  }
}
