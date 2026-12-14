import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { costOf, dec as d, postAdjustment, uuidv7 } from "@mercanta/domain";
import { postJournal } from "../finance/posting.js";
import { AdminGuard } from "../auth.js";
import { MockVsdc, type FiscalProvider } from "@mercanta/fiscal";
import { writeAudit } from "../inventory/inventory.controller.js";
import { CredentialsService } from "../credentials/credentials.service.js";
import { FISCAL_PROVIDER, FiscalService } from "../fiscal/fiscal.service.js";
import { PrismaService } from "../prisma.service.js";

const dec = (v: { toFixed(n: number): string }, n = 4) => v.toFixed(n);
const fiscalDoc = (d?: { kind: string; fiscalReceiptNo: number; receiptCounter: string; sdcId: string; sdcDateTime: Date; signature: string; internalData: string } | null) =>
  d ? { kind: d.kind, fiscalReceiptNo: d.fiscalReceiptNo, receiptCounter: d.receiptCounter, sdcId: d.sdcId, sdcDateTime: d.sdcDateTime, internalData: d.internalData, signature: d.signature } : null;
const dec4 = (v: { toFixed(n: number): string }) => v.toFixed(4);

@Controller("admin")
@UseGuards(AdminGuard)
export class AdminController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(FiscalService) private readonly fiscal: FiscalService, @Inject(FISCAL_PROVIDER) private readonly provider: FiscalProvider, @Inject(CredentialsService) private readonly creds: CredentialsService) {}

  @Get("cashiers")
  async cashiers() {
    const t = await this.prisma.till.findFirstOrThrow();
    return this.creds.list(t.companyId);
  }

  @Post("cashiers")
  async createCashier(@Req() req: { user?: { sub?: string } }, @Body() b: { name: string; role: "cashier" | "supervisor" | "manager"; pin: string }) {
    const t = await this.prisma.till.findFirstOrThrow();
    try { const c = await this.creds.create({ tenantId: t.tenantId, companyId: t.companyId, branchId: t.branchId }, b); await this.auditNow(req, "cashier.create", c.id, null, { name: c.name, role: c.role }); return c; } catch (e) { throw new BadRequestException({ code: "INVALID_CASHIER", detail: String((e as Error).message) }); }
  }

  @Post("cashiers/:id/pin")
  async setPin(@Req() req: { user?: { sub?: string } }, @Param("id") id: string, @Body() b: { pin: string }) {
    const r = await this.creds.setPin(id, b.pin).catch((e: Error) => { throw new BadRequestException({ code: "INVALID_PIN", detail: e.message }); });
    await this.auditNow(req, "cashier.set_pin", id, null, { version: r.version }); // never the PIN itself
    return r;
  }

  @Post("cashiers/:id/revoke")
  async revokeCashier(@Req() req: { user?: { sub?: string } }, @Param("id") id: string) {
    const r = await this.creds.revoke(id);
    await this.auditNow(req, "cashier.revoke", id, null, { revokedAt: r.revokedAt });
    return r;
  }

  private auditNow(req: { user?: { sub?: string } }, action: string, id: string, before: unknown, after: unknown) {
    return writeAudit(this.prisma as unknown as Prisma.TransactionClient, req.user?.sub ?? "admin-key", action, "cashier", id, before, after);
  }

  @Get("sessions")
  async sessions(@Query("limit") limit = "50") {
    const rows = await this.prisma.tillSession.findMany({ orderBy: { openedAt: "desc" }, take: Math.min(200, Number(limit) || 50), include: { close: true } });
    return rows.map((s) => ({ id: s.id, tillId: s.tillId, cashierId: s.cashierId, openedAt: s.openedAt, openingFloat: dec4(s.openingFloat), closedAt: s.close?.closedAt ?? null, counted: s.close ? dec4(s.close.counted) : null, expected: s.close ? dec4(s.close.expected) : null, variance: s.close ? dec4(s.close.variance) : null }));
  }

  @Get("fiscal")
  async fiscalStatus() {
    const [h, pending, recent] = await Promise.all([this.fiscal.health(), this.fiscal.pendingCount(), this.prisma.fiscalDocument.findMany({ orderBy: { seqNo: "desc" }, take: 50 })]);
    return {
      provider: h, pending, lastError: this.fiscal.lastError,
      note: "Mock provider: no RRA connectivity, no compliance claim.",
      recent: recent.map((d) => ({ fiscalReceiptNo: d.fiscalReceiptNo, receiptCounter: d.receiptCounter, kind: d.kind, sourceType: d.sourceType, sourceId: d.sourceId, sdcDateTime: d.sdcDateTime })),
    };
  }

  /** Demo/test switch for the mock provider only. */
  @Post("fiscal/sim")
  fiscalSim(@Body() body: { localDown?: boolean; rraLinkUp?: boolean }) {
    if (!(this.provider instanceof MockVsdc)) throw new BadRequestException({ code: "NOT_A_MOCK" });
    if (typeof body.localDown === "boolean") this.provider.localDown = body.localDown;
    if (typeof body.rraLinkUp === "boolean") this.provider.rraLinkUp = body.rraLinkUp;
    return { localDown: this.provider.localDown, rraLinkUp: this.provider.rraLinkUp };
  }

  @Post("fiscal/retry")
  fiscalRetry() { return this.fiscal.fiscalizePending(); }

  @Get("sales")
  async sales(@Query("limit") limit = "50") {
    const rows = await this.prisma.sale.findMany({ orderBy: { occurredAt: "desc" }, take: Math.min(200, Number(limit) || 50) });
    return rows.map((s) => ({ id: s.id, receiptNo: s.receiptNo, tillId: s.tillId, cashierId: s.cashierId, occurredAt: s.occurredAt, receivedAt: s.receivedAt, total: dec(s.total), taxTotal: dec(s.taxTotal), currency: s.currency }));
  }

  @Get("sales/:id")
  async sale(@Param("id") id: string) {
    const s = await this.prisma.sale.findUnique({ where: { id }, include: { lines: { orderBy: { lineNo: "asc" } }, payments: true } });
    if (!s) throw new NotFoundException({ code: "SALE_NOT_FOUND" });
    const movements = await this.prisma.stockMovement.findMany({ where: { sourceType: "sale", sourceId: id }, orderBy: { occurredAt: "asc" } });
    const conflicts = await this.prisma.syncConflict.findMany({ where: { tillId: s.tillId, details: { path: ["saleId"], equals: id } } });
    const refunds = await this.prisma.saleRefund.findMany({ where: { originalSaleId: id }, include: { lines: true }, orderBy: { occurredAt: "asc" } });
    const entries = await this.prisma.journalEntry.findMany({ where: { OR: [{ sourceType: "sale", sourceId: id }, { sourceType: "refund", sourceId: { in: refunds.map((r) => r.id) } }] }, include: { lines: { orderBy: { lineNo: "asc" } } }, orderBy: { postedAt: "asc" } });
    const docs = await this.prisma.fiscalDocument.findMany({ where: { OR: [{ sourceType: "sale", sourceId: id }, { sourceType: "refund", sourceId: { in: refunds.map((r) => r.id) } }] } });
    const saleDoc = docs.find((x) => x.sourceType === "sale");
    return {
      id: s.id, receiptNo: s.receiptNo, tillId: s.tillId, cashierId: s.cashierId, occurredAt: s.occurredAt, receivedAt: s.receivedAt, currency: s.currency,
      subtotal: dec(s.subtotal), taxTotal: dec(s.taxTotal), total: dec(s.total),
      flags: conflicts.map((c) => c.kind),
      fiscal: fiscalDoc(saleDoc),
      fiscalStatus: saleDoc ? "acknowledged" : "pending", // "acknowledged" only when the provider's response is stored
      lines: s.lines.map((l) => ({ lineNo: l.lineNo, sku: l.sku, name: l.name, unit: l.unit, quantity: dec(l.quantity, 6), unitPrice: dec(l.unitPrice), taxCode: l.taxCode, taxRate: dec(l.taxRate, 2), lineTotal: dec(l.lineTotal) })),
      payments: s.payments.map((p) => ({ method: p.method, amount: dec(p.amount), tendered: dec(p.tendered), change: dec(p.change), reference: p.reference, intentId: p.intentId })),
      refunds: refunds.map((r) => ({ fiscal: fiscalDoc(docs.find((x) => x.sourceId === r.id)), id: r.id, receiptNo: r.receiptNo, total: dec4(r.total), taxTotal: dec4(r.taxTotal), occurredAt: r.occurredAt, lines: r.lines.map((l) => ({ lineNo: l.saleLineNo, quantity: l.quantity.toFixed(6), lineTotal: dec4(l.lineTotal) })) })),
      journal: entries.map((e) => ({ id: e.id, postingType: e.postingType, postedAt: e.postedAt, lines: e.lines.map((l) => ({ account: l.accountCode, debit: dec4(l.debit), credit: dec4(l.credit) })) })),
      movements: movements.map((m) => ({ id: m.id, productId: m.productId, locationId: m.locationId, quantity: dec(m.quantity, 6), type: m.movementType, occurredAt: m.occurredAt })),
    };
  }

  @Get("stock/movements")
  async movements(@Query("productId") productId?: string, @Query("limit") limit = "100") {
    const rows = await this.prisma.stockMovement.findMany({ where: productId ? { productId } : {}, orderBy: { occurredAt: "desc" }, take: Math.min(500, Number(limit) || 100) });
    return rows.map((m) => ({ id: m.id, productId: m.productId, locationId: m.locationId, quantity: dec(m.quantity, 6), type: m.movementType, sourceType: m.sourceType, sourceId: m.sourceId, occurredAt: m.occurredAt }));
  }

  @Get("stock/balances")
  async balances() {
    const rows = await this.prisma.$queryRaw<{ product_id: string; location_id: string; quantity: { toFixed(n: number): string }; sku: string; names: Record<string, string> }[]>`
      SELECT b.product_id, b.location_id, b.quantity, p.sku, p.names FROM stock_balance b JOIN product p ON p.id = b.product_id ORDER BY p.sku`;
    return rows.map((r) => ({ productId: r.product_id, locationId: r.location_id, sku: r.sku, name: r.names.en ?? r.sku, quantity: dec(r.quantity, 6) }));
  }

  @Get("tills")
  async tills() {
    const t = await this.prisma.till.findMany();
    return t.map((x) => ({ id: x.id, name: x.name, lastAckedSeq: Number(x.lastAckedSeq), lastSyncAt: x.lastSyncAt }));
  }

  @Get("conflicts")
  conflicts() {
    return this.prisma.syncConflict.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  }

  @Get("journal")
  async journal(@Query("limit") limit = "100") {
    const rows = await this.prisma.journalEntry.findMany({ orderBy: { postedAt: "desc" }, take: Math.min(500, Number(limit) || 100), include: { lines: { orderBy: { lineNo: "asc" } } } });
    return rows.map((e) => ({ id: e.id, postingType: e.postingType, sourceType: e.sourceType, sourceId: e.sourceId, postedAt: e.postedAt, lines: e.lines.map((l) => ({ account: l.accountCode, debit: dec4(l.debit), credit: dec4(l.credit) })) }));
  }

  @Get("trial-balance")
  async trialBalance() {
    const rows = await this.prisma.$queryRaw<{ code: string; name: string; type: string; debit: Prisma.Decimal; credit: Prisma.Decimal; balance: Prisma.Decimal }[]>`SELECT * FROM reporting.v_trial_balance ORDER BY code`;
    const totalDebit = rows.reduce((x, r) => x.plus(r.debit), new Prisma.Decimal(0));
    const totalCredit = rows.reduce((x, r) => x.plus(r.credit), new Prisma.Decimal(0));
    return { rows: rows.map((r) => ({ code: r.code, name: r.name, type: r.type, debit: dec4(r.debit), credit: dec4(r.credit), balance: dec4(r.balance) })), totalDebit: dec4(totalDebit), totalCredit: dec4(totalCredit), balanced: totalDebit.eq(totalCredit) };
  }

  /** Stock adjustment (signed quantity delta) with its journal posting, valued at the product's current cost. */
  @Post("stock/adjustments")
  async adjust(@Req() req: { user?: { sub?: string } }, @Body() body: { productId: string; locationId?: string; quantity: string; reason: string; type?: string; occurredAt?: string }) {
    if (body?.type !== undefined && !["adjustment", "wastage", "internal_use"].includes(body.type)) throw new BadRequestException({ code: "INVALID_ADJUSTMENT_TYPE" });
    if (!body?.productId || !/^-?\d+(\.\d+)?$/.test(String(body.quantity)) || !body.reason?.trim()) throw new BadRequestException({ code: "INVALID_ADJUSTMENT" });
    const product = await this.prisma.product.findUnique({ where: { id: body.productId } });
    if (!product) throw new NotFoundException({ code: "PRODUCT_NOT_FOUND" });
    const branch = await this.prisma.branch.findFirstOrThrow({ include: { company: true, locations: true } });
    const locationId = body.locationId ?? branch.locations[0]!.id;
    return this.prisma.$transaction(async (tx) => {
      const r = await this.writeAdjustment(tx, { tenantId: branch.company.tenantId, companyId: branch.companyId, branchId: branch.id }, locationId, product, body.quantity, body.reason, body.occurredAt ? new Date(body.occurredAt) : new Date(), body.type ?? "adjustment");
      await writeAudit(tx, req.user?.sub ?? "admin-key", `stock.${body.type ?? "adjustment"}`, "stock_movement", r.movementId, null, { productId: body.productId, quantity: body.quantity, reason: body.reason });
      return r;
    });
  }

  /** Reconciliation of an OVERSOLD conflict: restores the negative balance to zero with an adjustment movement (never edits the sale). */
  @Post("conflicts/:id/resolve")
  async resolve(@Param("id") id: string) {
    const c = await this.prisma.syncConflict.findUnique({ where: { id } });
    if (!c) throw new NotFoundException({ code: "CONFLICT_NOT_FOUND" });
    if (c.resolvedAt) return { alreadyResolved: true };
    if (c.kind !== "OVERSOLD") throw new BadRequestException({ code: "NOT_RESOLVABLE", detail: `kind ${c.kind} needs manual review` });
    const till = await this.prisma.till.findUniqueOrThrow({ where: { id: c.tillId } });
    const productIds = (c.details as { productIds: string[] }).productIds;
    return this.prisma.$transaction(async (tx) => {
      const out: string[] = [];
      for (const pid of [...productIds].sort()) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${pid}))`;
        const bal = await tx.$queryRaw<{ q: Prisma.Decimal }[]>`SELECT COALESCE(SUM(quantity),0) AS q FROM stock_movement WHERE product_id = ${pid}::uuid AND location_id = ${till.locationId}::uuid`;
        const q = bal[0]!.q;
        if (q.gte(0)) continue;
        const product = await tx.product.findUniqueOrThrow({ where: { id: pid } });
        const m = await this.writeAdjustment(tx, till, till.locationId, product, q.abs().toFixed(6), `Oversell reconciliation for conflict ${id}`, new Date(), "adjustment");
        out.push(m.movementId);
      }
      await tx.syncConflict.update({ where: { id }, data: { resolvedAt: new Date() } });
      return { resolved: true, adjustmentMovements: out };
    });
  }

  private async writeAdjustment(tx: Prisma.TransactionClient, ctx: { tenantId: string; companyId: string; branchId: string }, locationId: string, product: { id: string; unit: string; unitCost: Prisma.Decimal }, quantity: string, reason: string, at: Date, type: string) {
    const movementId = uuidv7();
    const unitCost = product.unitCost.toFixed(4);
    await tx.stockMovement.create({
      data: { id: movementId, tenantId: ctx.tenantId, companyId: ctx.companyId, branchId: ctx.branchId, locationId, productId: product.id, quantity, unit: product.unit, unitCost, movementType: type, sourceType: "adjustment", sourceId: movementId, idempotencyKey: `adj:${movementId}`, occurredAt: at },
    });
    const value = costOf([{ quantity, unitCost }]);
    await postJournal(tx, ctx, postAdjustment({ value }), { type: "adjustment", id: movementId }, at);
    await tx.outboxEvent.create({ data: { id: uuidv7(), aggregate: "stock", eventType: "stock.adjusted", payload: { movementId, reason } } });
    return { movementId, reason };
  }
}
