import { BadRequestException, ConflictException, Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { EventBatchSchema, ReservationRequestSchema, type CatalogueDelta, type EventBatchResult, type EventResult, type ReservationConflict, type StockSnapshot, type TillEvent } from "@mercanta/contracts";
import { costOf, postRefund, postSale, uuidv7 } from "@mercanta/domain";
import { postJournal } from "../finance/posting.js";
import { PrismaService } from "../prisma.service.js";

const RESERVATION_TTL_MS = 10 * 60 * 1000;

class BusinessReject extends Error {
  constructor(public code: string, public detail: string) { super(`${code}: ${detail}`); }
}
class ReservationRefused extends Error {}

interface TillRow { id: string; tenantId: string; companyId: string; branchId: string; locationId: string; lastAckedSeq: bigint }

@Injectable()
export class SyncService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async catalogue(since?: string): Promise<CatalogueDelta> {
    const sinceDate = since ? new Date(since) : new Date(0);
    const products = await this.prisma.product.findMany({
      where: { updatedAt: { gt: sinceDate } },
      include: { barcodes: true, tax: true },
      orderBy: { updatedAt: "asc" },
    });
    const last = products.at(-1)?.updatedAt ?? sinceDate;
    return {
      cursor: last.toISOString(),
      serverTime: new Date().toISOString(),
      products: products.map((p) => ({
        productId: p.id,
        sku: p.sku,
        name: ((p.names as Record<string, string>).en ?? p.sku),
        unit: p.unit,
        taxCode: p.taxCode,
        taxRate: p.tax.rate.toFixed(2),
        unitPrice: p.unitPrice.toFixed(4),
        isStocked: p.isStocked,
        barcodes: p.barcodes.map((b) => b.code),
      })),
    };
  }

  /**
   * Accepts a batch of till events. At-least-once from the till, exactly-once effect here:
   * every event is committed in its own transaction keyed by idempotency_key (unique).
   * ackedThroughSeq is the highest contiguous seq processed, so the till resumes from it.
   */
  async ingest(till: TillRow, body: unknown): Promise<EventBatchResult> {
    const parsed = EventBatchSchema.safeParse(body);
    if (!parsed.success) {
      // Whole-batch shape errors: nothing is processed, nothing acked.
      return { results: [{ idempotencyKey: "", outcome: "rejected", error: { code: "INVALID_BATCH", detail: parsed.error.message.slice(0, 500) } }], ackedThroughSeq: Number(till.lastAckedSeq) };
    }
    const events = [...parsed.data.events].sort((a, b) => a.seq - b.seq);
    const results: EventResult[] = [];
    const processed = new Set<number>();
    for (const ev of events) {
      const r = await this.ingestOne(till, ev);
      results.push(r);
      processed.add(ev.seq); // accepted, duplicate or dead-lettered rejection: all are "dealt with"
    }
    let cursor = Number((await this.prisma.till.findUniqueOrThrow({ where: { id: till.id } })).lastAckedSeq);
    while (processed.has(cursor + 1)) cursor += 1;
    await this.prisma.till.update({ where: { id: till.id }, data: { lastAckedSeq: BigInt(cursor), lastSyncAt: new Date() } });
    return { results, ackedThroughSeq: cursor };
  }

  private async ingestOne(till: TillRow, ev: TillEvent): Promise<EventResult> {
    const p = ev.payload;
    if (p.tillId !== till.id || ev.idempotencyKey !== `${till.id}:${ev.seq}`) {
      await this.deadLetter(till.id, "INVALID_EVENT", { idempotencyKey: ev.idempotencyKey, reason: "till/key mismatch" });
      return { idempotencyKey: ev.idempotencyKey, outcome: "rejected", error: { code: "KEY_MISMATCH", detail: "tillId or idempotencyKey does not match path/seq" } };
    }
    try {
      const flags = await this.prisma.$transaction(
        (tx) => (ev.eventType === "sale.completed" ? this.acceptSale(tx, till, ev) : this.acceptRefund(tx, till, ev)),
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15000 },
      );
      return { idempotencyKey: ev.idempotencyKey, outcome: "accepted", ...(flags.length ? { flags } : {}) };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        return { idempotencyKey: ev.idempotencyKey, outcome: "duplicate" };
      }
      const reject = e instanceof BusinessReject ? e : /refund exceeds sold/.test(String((e as Error)?.message)) ? new BusinessReject("REFUND_EXCEEDS_SOLD", "Refund exceeds the quantity or amount sold") : null;
      if (reject) {
        await this.deadLetter(till.id, "INVALID_EVENT", { idempotencyKey: ev.idempotencyKey, code: reject.code, detail: reject.detail });
        return { idempotencyKey: ev.idempotencyKey, outcome: "rejected", error: { code: reject.code, detail: reject.detail } };
      }
      throw e; // infrastructure failure: surface as 5xx so the till retries; nothing was committed
    }
  }

  private async acceptSale(tx: Prisma.TransactionClient, till: TillRow, ev: Extract<TillEvent, { eventType: "sale.completed" }>): Promise<string[]> {
    const p = ev.payload;
    const products = await tx.product.findMany({ where: { id: { in: p.lines.map((l) => l.productId) } } });
    const info = new Map(products.map((x) => [x.id, { stocked: x.isStocked, cost: x.unitCost }]));
    await tx.sale.create({
      data: {
        id: p.saleId, tenantId: till.tenantId, companyId: till.companyId, branchId: till.branchId, locationId: till.locationId,
        tillId: till.id, terminalSeq: BigInt(ev.seq), idempotencyKey: ev.idempotencyKey, receiptNo: p.receiptNo, cashierId: p.cashierId,
        occurredAt: new Date(ev.occurredAt), currency: p.currency,
        subtotal: p.subtotal, taxTotal: p.taxTotal, total: p.total, flags: [],
        lines: { create: p.lines.map((l) => ({ id: uuidv7(), lineNo: l.lineNo, productId: l.productId, sku: l.sku, name: l.name, unit: l.unit, quantity: l.quantity, unitPrice: l.unitPrice, taxCode: l.taxCode, taxRate: l.taxRate, lineTotal: l.lineTotal })) },
        payments: { create: p.payments.map((m) => ({ id: uuidv7(), method: m.method, amount: m.amount, tendered: m.tendered, change: m.change })) },
      },
    });
    const oversold: string[] = [];
    const costLines: Array<{ quantity: string; unitCost: string }> = [];
    // Lock products in a stable order so concurrent sales/reservations cannot deadlock.
    for (const l of [...p.lines].sort((a, b) => (a.productId < b.productId ? -1 : 1))) {
      const pi = info.get(l.productId);
      if (pi && !pi.stocked) continue;
      const unitCost = pi?.cost.toFixed(4) ?? "0.0000";
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${l.productId}))`;
      await tx.stockMovement.create({
        data: {
          id: uuidv7(), tenantId: till.tenantId, companyId: till.companyId, branchId: till.branchId, locationId: till.locationId,
          productId: l.productId, quantity: `-${l.quantity}`, unit: l.unit, unitCost, movementType: "sale", sourceType: "sale", sourceId: p.saleId,
          idempotencyKey: `${ev.idempotencyKey}:${l.lineNo}`, occurredAt: new Date(ev.occurredAt),
        },
      });
      costLines.push({ quantity: l.quantity, unitCost });
      const bal = await tx.$queryRaw<{ quantity: Prisma.Decimal }[]>`
        SELECT COALESCE(SUM(quantity),0) AS quantity FROM stock_movement WHERE product_id = ${l.productId}::uuid AND location_id = ${till.locationId}::uuid`;
      if (bal[0] && bal[0].quantity.lt(0)) oversold.push(l.productId);
    }
    await postJournal(tx, till, postSale({ total: p.total, taxTotal: p.taxTotal, cost: costOf(costLines) }), { type: "sale", id: p.saleId }, new Date(ev.occurredAt));
    await tx.stockReservation.updateMany({ where: { saleId: p.saleId, consumedAt: null }, data: { consumedAt: new Date() } });
    await tx.outboxEvent.create({ data: { id: uuidv7(), aggregate: "sale", eventType: "sale.accepted", payload: { saleId: p.saleId } } });
    if (oversold.length) {
      await tx.syncConflict.create({ data: { id: uuidv7(), tillId: till.id, kind: "OVERSOLD", details: { saleId: p.saleId, productIds: oversold } } });
    }
    return oversold.length ? ["OVERSOLD"] : [];
  }

  private async acceptRefund(tx: Prisma.TransactionClient, till: TillRow, ev: Extract<TillEvent, { eventType: "sale.refunded" }>): Promise<string[]> {
    const p = ev.payload;
    const original = await tx.sale.findUnique({ where: { id: p.originalSaleId }, include: { lines: true } });
    if (!original || original.companyId !== till.companyId) throw new BusinessReject("REFUND_ORIGINAL_NOT_FOUND", `Original sale ${p.originalSaleId} is unknown to the server`);
    const origMovements = await tx.stockMovement.findMany({ where: { sourceType: "sale", sourceId: original.id } });
    const costByProduct = new Map(origMovements.map((m) => [m.productId, m.unitCost]));
    await tx.saleRefund.create({
      data: {
        id: p.refundId, tenantId: till.tenantId, companyId: till.companyId, branchId: till.branchId, locationId: till.locationId, tillId: till.id,
        terminalSeq: BigInt(ev.seq), idempotencyKey: ev.idempotencyKey, originalSaleId: original.id, receiptNo: p.receiptNo, cashierId: p.cashierId,
        occurredAt: new Date(ev.occurredAt), currency: p.currency, subtotal: p.subtotal, taxTotal: p.taxTotal, total: p.total,
      },
    });
    const costLines: Array<{ quantity: string; unitCost: string }> = [];
    for (const l of [...p.lines].sort((a, b) => (a.productId < b.productId ? -1 : 1))) {
      const sold = original.lines.find((x) => x.lineNo === l.lineNo && x.productId === l.productId);
      if (!sold) throw new BusinessReject("REFUND_LINE_MISMATCH", `Line ${l.lineNo} does not match the original sale`);
      // The trigger on sale_refund_line enforces quantity/amount <= sold under concurrency.
      await tx.saleRefundLine.create({ data: { id: uuidv7(), refundId: p.refundId, saleLineNo: l.lineNo, saleId: original.id, productId: l.productId, quantity: l.quantity, lineTotal: l.lineTotal } });
      if (!costByProduct.has(l.productId)) continue; // non-stocked line: no goods movement
      const unitCost = costByProduct.get(l.productId)!.toFixed(4);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${l.productId}))`;
      await tx.stockMovement.create({
        data: {
          id: uuidv7(), tenantId: till.tenantId, companyId: till.companyId, branchId: till.branchId, locationId: till.locationId,
          productId: l.productId, quantity: l.quantity, unit: sold.unit, unitCost, movementType: "sale_return", sourceType: "refund", sourceId: p.refundId,
          idempotencyKey: `${ev.idempotencyKey}:${l.lineNo}`, occurredAt: new Date(ev.occurredAt),
        },
      });
      costLines.push({ quantity: l.quantity, unitCost });
    }
    await postJournal(tx, till, postRefund({ total: p.total, taxTotal: p.taxTotal, cost: costOf(costLines) }), { type: "refund", id: p.refundId }, new Date(ev.occurredAt));
    await tx.outboxEvent.create({ data: { id: uuidv7(), aggregate: "refund", eventType: "refund.accepted", payload: { refundId: p.refundId } } });
    return [];
  }

  /** Reserve stock at the store authority before a sale (ADR 012). All-or-nothing; idempotent per saleId. */
  async reserve(till: TillRow, body: unknown): Promise<{ expiresAt: string }> {
    const parsed = ReservationRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException({ code: "INVALID_RESERVATION", detail: parsed.error.message.slice(0, 300) });
    const req = parsed.data;
    const expiresAt = new Date(Date.now() + RESERVATION_TTL_MS);
    const conflicts: ReservationConflict["items"] = [];
    await this.prisma.$transaction(async (tx) => {
      const products = await tx.product.findMany({ where: { id: { in: req.lines.map((l) => l.productId) } } });
      const stocked = new Map(products.map((x) => [x.id, x.isStocked]));
      for (const l of [...req.lines].sort((a, b) => (a.productId < b.productId ? -1 : 1))) {
        if (stocked.get(l.productId) === false) continue;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${l.productId}))`;
        const bal = await tx.$queryRaw<{ q: Prisma.Decimal }[]>`SELECT COALESCE(SUM(quantity),0) AS q FROM stock_movement WHERE product_id = ${l.productId}::uuid AND location_id = ${till.locationId}::uuid`;
        const held = await tx.$queryRaw<{ q: Prisma.Decimal }[]>`
          SELECT COALESCE(SUM(quantity),0) AS q FROM stock_reservation
          WHERE product_id = ${l.productId}::uuid AND location_id = ${till.locationId}::uuid AND consumed_at IS NULL AND expires_at > now() AND sale_id <> ${req.saleId}::uuid`;
        const available = bal[0]!.q.minus(held[0]!.q);
        if (available.lt(l.quantity)) conflicts.push({ productId: l.productId, available: available.toFixed(6), requested: new Prisma.Decimal(l.quantity).toFixed(6) });
        else {
          await tx.stockReservation.upsert({
            where: { saleId_productId: { saleId: req.saleId, productId: l.productId } },
            update: { quantity: l.quantity, expiresAt, consumedAt: null },
            create: { id: uuidv7(), tillId: till.id, locationId: till.locationId, saleId: req.saleId, productId: l.productId, quantity: l.quantity, expiresAt },
          });
        }
      }
      if (conflicts.length) throw new ReservationRefused();
    }).catch((e) => { if (!(e instanceof ReservationRefused)) throw e; });
    if (conflicts.length) throw new ConflictException({ code: "INSUFFICIENT_STOCK", items: conflicts } satisfies ReservationConflict);
    return { expiresAt: expiresAt.toISOString() };
  }

  async release(saleId: string): Promise<void> {
    await this.prisma.stockReservation.deleteMany({ where: { saleId, consumedAt: null } });
  }

  async stockSnapshot(till: TillRow): Promise<StockSnapshot> {
    const rows = await this.prisma.$queryRaw<{ product_id: string; quantity: Prisma.Decimal }[]>`SELECT product_id, quantity FROM stock_balance WHERE location_id = ${till.locationId}::uuid`;
    const tillCount = await this.prisma.till.count({ where: { branchId: till.branchId } });
    return { serverTime: new Date().toISOString(), tillCount, items: rows.map((r) => ({ productId: r.product_id, onHand: r.quantity.toFixed(6) })) };
  }

  private async deadLetter(tillId: string, kind: string, details: Prisma.InputJsonValue) {
    await this.prisma.syncConflict.create({ data: { id: uuidv7(), tillId, kind, details } });
  }

  async status(till: TillRow) {
    const t = await this.prisma.till.findUniqueOrThrow({ where: { id: till.id } });
    return { ackedThroughSeq: Number(t.lastAckedSeq), serverTime: new Date().toISOString() };
  }
}
