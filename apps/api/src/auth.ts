import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { createHash, timingSafeEqual } from "node:crypto";
import { createLocalJWKSet, createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { PrismaService } from "./prisma.service.js";

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Till device token (ADR 004): tills authenticate as devices, never as Keycloak users. */
@Injectable()
export class DeviceGuard implements CanActivate {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const h: string | undefined = req.headers["authorization"];
    const tillId: string | undefined = req.params?.tillId;
    if (!h?.startsWith("Bearer ") || !tillId) throw new UnauthorizedException({ code: "UNAUTHENTICATED" });
    const till = await this.prisma.till.findUnique({ where: { id: tillId } });
    const given = Buffer.from(hashToken(h.slice(7)));
    const want = Buffer.from(till?.deviceTokenHash ?? "x".repeat(64));
    if (!till || given.length !== want.length || !timingSafeEqual(given, want)) throw new UnauthorizedException({ code: "UNAUTHENTICATED" });
    req.till = till;
    return true;
  }
}

const ADMIN_ROLES = ["owner", "manager", "accountant", "storekeeper", "purchaser", "supervisor"];

let jwks: JWTVerifyGetKey | null = null;
function keySet(): JWTVerifyGetKey | null {
  if (jwks) return jwks;
  if (process.env.OIDC_JWKS_JSON) return (jwks = createLocalJWKSet(JSON.parse(process.env.OIDC_JWKS_JSON)));
  if (process.env.OIDC_JWKS_URL) return (jwks = createRemoteJWKSet(new URL(process.env.OIDC_JWKS_URL)));
  return null;
}
/** Test hook: forget the cached key set after changing the OIDC_* environment. */
export function resetOidcCache() { jwks = null; }

/**
 * Back-office auth (ADR 004/001). When OIDC_JWKS_URL (Keycloak realm certs endpoint) or OIDC_JWKS_JSON is set, a Bearer JWT is verified
 * (signature, OIDC_ISSUER, OIDC_AUDIENCE when set, expiry) and must carry a back-office role in `realm_access.roles`.
 * The static x-api-key remains as a DEV FALLBACK ONLY, and is disabled when OIDC is configured unless ADMIN_API_KEY_ENABLED=1.
 * Not yet exercised against a real Keycloak: only against locally signed tokens.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const keys = keySet();
    const h: string | undefined = req.headers["authorization"];
    if (keys && h?.startsWith("Bearer ")) {
      try {
        const { payload } = await jwtVerify(h.slice(7), keys, { issuer: process.env.OIDC_ISSUER, audience: process.env.OIDC_AUDIENCE });
        const roles = ((payload.realm_access as { roles?: string[] } | undefined)?.roles ?? []).map((r) => r.toLowerCase());
        if (!roles.some((r) => ADMIN_ROLES.includes(r))) throw new ForbiddenException({ code: "FORBIDDEN" });
        req.user = { sub: payload.sub, roles };
        return true;
      } catch (e) {
        if (e instanceof ForbiddenException) throw e;
        throw new UnauthorizedException({ code: "UNAUTHENTICATED" });
      }
    }
    if (keys && process.env.ADMIN_API_KEY_ENABLED !== "1") throw new UnauthorizedException({ code: "UNAUTHENTICATED" });
    const key = process.env.ADMIN_API_KEY ?? "dev-admin-key";
    if (req.headers["x-api-key"] !== key) throw new UnauthorizedException({ code: "UNAUTHENTICATED" });
    return true;
  }
}
