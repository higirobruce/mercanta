import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { createHash, timingSafeEqual } from "node:crypto";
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

/**
 * PLACEHOLDER for back-office auth. The design calls for Keycloak OIDC (ADR 004/001);
 * Slice 1 uses a static API key so the admin portal can be demonstrated. Do not ship this.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest();
    const key = process.env.ADMIN_API_KEY ?? "dev-admin-key";
    if (req.headers["x-api-key"] !== key) throw new UnauthorizedException({ code: "UNAUTHENTICATED" });
    return true;
  }
}
