import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PAYMENT_METHODS, ProviderUnavailable, type PaymentMethod, type PaymentProvider, type ProviderState } from "@mercanta/payments";
import type { PaymentIntentView } from "@mercanta/contracts";
import { uuidv7 } from "@mercanta/domain";
import { PrismaService } from "../prisma.service.js";

export const PAYMENT_PROVIDERS = Symbol("PAYMENT_PROVIDERS");
export type Providers = Record<PaymentMethod, PaymentProvider>;

/** A payment that has not been answered by then moves to pending_reconcile: unknown, not paid, never auto-failed (FRD M08-R01). */
export const INTENT_TTL_MS = 2 * 60_000;

type Intent = Prisma.PaymentIntentGetPayload<object>;
interface TillScope { id: string; tenantId: string; companyId: string; branchId: string }

@Injectable()
export class PaymentsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(PAYMENT_PROVIDERS) private readonly providers: Providers) {}

  view(i: Intent): PaymentIntentView {
    return { intentId: i.id, method: i.method as PaymentMethod, amount: i.amount.toFixed(4), status: i.status as PaymentIntentView["status"], reference: i.providerRef, reason: i.reason };
  }

  /**
   * Moves an intent along the state machine, compare-and-set on the status we read: two concurrent pollers cannot both apply a transition,
   * and the DB trigger rejects illegal ones. Returns the intent as it stands afterwards.
   */
  private async transition(i: Intent, to: Intent["status"], patch: { providerRef?: string; reason?: string | null } = {}, detail?: Prisma.InputJsonValue): Promise<Intent> {
    if (i.status === to && !patch.providerRef) return i;
    const done = await this.prisma.$transaction(async (tx) => {
      const r = await tx.paymentIntent.updateMany({ where: { id: i.id, status: i.status }, data: { status: to, updatedAt: new Date(), ...(patch.providerRef ? { providerRef: patch.providerRef } : {}), ...(patch.reason !== undefined ? { reason: patch.reason } : {}) } });
      if (r.count === 1) await tx.paymentEvent.create({ data: { id: uuidv7(), intentId: i.id, fromStatus: i.status, toStatus: to, detail } });
      return r.count === 1;
    });
    const fresh = await this.prisma.paymentIntent.findUniqueOrThrow({ where: { id: i.id } });
    return done ? fresh : fresh; // lost the race: the winner's state is the truth
  }

  private applyProvider(i: Intent, st: ProviderState): Promise<Intent> {
    const map = { pending: "pending", captured: "captured", failed: "failed", cancelled: "cancelled" } as const;
    return this.transition(i, map[st.status], { providerRef: st.providerRef, reason: st.reason ?? null }, { provider: st.status });
  }

  async initiate(till: TillScope, body: { intentId?: string; method?: string; amount?: string; msisdn?: string }): Promise<PaymentIntentView> {
    const { intentId, method, amount, msisdn } = body ?? {};
    if (!intentId || !/^[0-9a-f-]{36}$/i.test(intentId)) throw new BadRequestException({ code: "INVALID_PAYMENT", detail: "intentId must be a UUID" });
    if (!PAYMENT_METHODS.includes(method as PaymentMethod)) throw new BadRequestException({ code: "INVALID_PAYMENT", detail: "unknown method" });
    if (!amount || !/^\d+(\.\d{1,4})?$/.test(amount) || Number(amount) <= 0) throw new BadRequestException({ code: "INVALID_PAYMENT", detail: "amount must be a positive decimal" });
    if (method !== "card" && !/^\d{9,15}$/.test(msisdn ?? "")) throw new BadRequestException({ code: "INVALID_PAYMENT", detail: "msisdn (digits only) is required for mobile money" });
    const existing = await this.prisma.paymentIntent.findUnique({ where: { id: intentId } });
    if (existing) {
      if (existing.tillId !== till.id || existing.method !== method || !existing.amount.eq(amount)) throw new ConflictException({ code: "INTENT_MISMATCH" });
      return this.view(await this.refreshIntent(existing, false));
    }
    const created = await this.prisma.paymentIntent.create({
      data: { id: intentId, tenantId: till.tenantId, companyId: till.companyId, branchId: till.branchId, tillId: till.id, method: method!, amount: amount, currency: "RWF", msisdn: msisdn ?? null, status: "initiated", expiresAt: new Date(Date.now() + INTENT_TTL_MS) },
    });
    await this.prisma.paymentEvent.create({ data: { id: uuidv7(), intentId, toStatus: "initiated" } });
    return this.view(await this.refreshIntent(created, false));
  }

  /** Asks the provider for the current truth and applies it. A provider that cannot be reached changes nothing, until the deadline passes. */
  async refreshIntent(i: Intent, poll = true): Promise<Intent> {
    if (["captured", "failed", "cancelled"].includes(i.status)) return i;
    const provider = this.providers[i.method as PaymentMethod];
    try {
      if (i.status === "initiated") {
        const st = await provider.initiate({ intentId: i.id, method: i.method as PaymentMethod, amount: i.amount.toFixed(4), currency: i.currency, msisdn: i.msisdn ?? undefined });
        i = await this.applyProvider(i, st);
        if (i.status !== "pending" || !poll) return i;
      }
      if (i.providerRef && poll) i = await this.applyProvider(i, await provider.status(i.providerRef));
    } catch (e) {
      if (!(e instanceof ProviderUnavailable)) throw e;
    }
    if ((i.status === "initiated" || i.status === "pending") && i.expiresAt.getTime() <= Date.now()) {
      i = await this.transition(i, "pending_reconcile", { reason: "TIMEOUT" }, { deadline: i.expiresAt.toISOString() });
    }
    return i;
  }

  async status(till: TillScope, intentId: string): Promise<PaymentIntentView> {
    const i = await this.prisma.paymentIntent.findUnique({ where: { id: intentId } });
    if (!i) throw new NotFoundException({ code: "INTENT_NOT_FOUND" });
    if (i.tillId !== till.id) throw new ForbiddenException({ code: "INTENT_OTHER_TILL" });
    return this.view(await this.refreshIntent(i));
  }

  /** The cashier backs out. Only a not-yet-captured payment can be cancelled; if the gateway cannot confirm, the outcome is unknown. */
  async cancel(till: TillScope, intentId: string): Promise<PaymentIntentView> {
    let i = await this.prisma.paymentIntent.findUnique({ where: { id: intentId } });
    if (!i) throw new NotFoundException({ code: "INTENT_NOT_FOUND" });
    if (i.tillId !== till.id) throw new ForbiddenException({ code: "INTENT_OTHER_TILL" });
    if (["captured", "failed", "cancelled"].includes(i.status)) return this.view(i);
    if (!i.providerRef) return this.view(await this.transition(i, "cancelled", { reason: "CANCELLED_BEFORE_SEND" }));
    try {
      i = await this.applyProvider(i, await this.providers[i.method as PaymentMethod].cancel(i.providerRef));
    } catch (e) {
      if (!(e instanceof ProviderUnavailable)) throw e;
      i = await this.transition(i, "pending_reconcile", { reason: "CANCEL_UNCONFIRMED" });
    }
    return this.view(i);
  }

  // ----- back office -----
  async list(status?: string) {
    const rows = await this.prisma.paymentIntent.findMany({ where: status ? { status } : {}, orderBy: { createdAt: "desc" }, take: 100 });
    return rows.map((i) => ({ ...this.view(i), tillId: i.tillId, msisdn: i.msisdn ? `${i.msisdn.slice(0, 3)}***${i.msisdn.slice(-2)}` : null, createdAt: i.createdAt, expiresAt: i.expiresAt }));
  }

  /** Resolves an unknown outcome against the provider's truth. With cancelIfPending the gateway is asked to cancel a still-pending payment. */
  async reconcile(intentId: string, cancelIfPending = false) {
    let i = await this.prisma.paymentIntent.findUnique({ where: { id: intentId } });
    if (!i) throw new NotFoundException({ code: "INTENT_NOT_FOUND" });
    if (!i.providerRef) throw new BadRequestException({ code: "NO_PROVIDER_REFERENCE", detail: "the gateway never acknowledged this payment" });
    if (["captured", "failed", "cancelled"].includes(i.status)) return this.view(i);
    const provider = this.providers[i.method as PaymentMethod];
    try {
      let st = await provider.status(i.providerRef);
      if (st.status === "pending" && cancelIfPending) st = await provider.cancel(i.providerRef);
      if (st.status === "pending") return this.view(i); // still unknown at the gateway: stays pending_reconcile
      i = await this.applyProvider(i, st);
    } catch (e) {
      if (!(e instanceof ProviderUnavailable)) throw e;
      throw new ConflictException({ code: "PROVIDER_UNAVAILABLE" });
    }
    return this.view(i);
  }

  /** Money we hold with no sale behind it: captured, older than the grace period, not referenced by any sale payment. Needs a human (refund or late sale). */
  async unused(graceMs = 15 * 60_000) {
    const rows = await this.prisma.$queryRaw<{ id: string; method: string; amount: Prisma.Decimal; till_id: string; created_at: Date; provider_ref: string }[]>`
      SELECT i.id, i.method, i.amount, i.till_id, i.created_at, i.provider_ref FROM payment_intent i
      WHERE i.status = 'captured' AND i.created_at < now() - (${graceMs}::int * interval '1 millisecond')
        AND NOT EXISTS (SELECT 1 FROM sale_payment p WHERE p.intent_id = i.id) ORDER BY i.created_at`;
    return rows.map((r) => ({ intentId: r.id, method: r.method, amount: r.amount.toFixed(4), tillId: r.till_id, createdAt: r.created_at, reference: r.provider_ref }));
  }

  async events(intentId: string) {
    return this.prisma.paymentEvent.findMany({ where: { intentId }, orderBy: [{ at: "asc" }, { id: "asc" }] });
  }
}
