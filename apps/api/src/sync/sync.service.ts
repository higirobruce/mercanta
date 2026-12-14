import { BadRequestException, ConflictException, Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { EventBatchSchema, ReservationRequestSchema, type CatalogueDelta, type EventBatchResult, type EventResult, type ReservationConflict, type StockSnapshot, type TillEvent } from "@mercanta/contracts";
import { costOf, postCashVariance, postRefund, postSale, uuidv7 } from "@mercanta/domain";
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
        (tx) => {
          switch (ev.eventType) {
            case "sale.completed": return this.acceptSale(tx, till, ev);
            case "sale.refunded": return this.acceptRefund(tx, till, ev);
            case "session.opened": return this.acceptSessionOpened(tx, till, ev);
            case "session.cash_moved": return this.acceptCashMoved(tx, till, ev);
            case "session.closed": return this.acceptSessionClosed(tx, till, ev);
          }
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15000 },
      );
      return { idempotencyKey: ev.idempotencyKey, outcome: "accepted", ...(flags.length ? { flags } : {}) };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && /intent/.test(JSON.stringify(e.meta ?? {}))) {
        // A concurrent sale took the same payment intent first: this one is a conflict, not a replay.
        await this.deadLetter(till.id, "INVALID_EVENT", { idempotencyKey: ev.idempotencyKey, code: "PAYMENT_REUSED" });
        return { idempotencyKey: ev.idempotencyKey, outcome: "rejected", error: { code: "PAYMENT_REUSED", detail: "payment intent already backs another sale" } };
      }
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
    // Tenders must add up to the sale total (a tampered or buggy till is rejected, not posted), and each non-cash tender must be backed by a captured intent.
    const tenderSum = p.payments.reduce((a, m) => a.plus(m.amount), new Prisma.Decimal(0));
    if (!tenderSum.eq(p.total)) throw new BusinessReject("PAYMENT_TOTAL_MISMATCH", `payments ${tenderSum.toFixed(4)} != total ${p.total}`);
    const unverified: string[] = [];
    for (const m of p.payments) {
      if (m.method === "cash") continue;
      if (await tx.salePayment.findUnique({ where: { intentId: m.intentId } })) throw new BusinessReject("PAYMENT_REUSED", `payment intent ${m.intentId} already backs another sale`);
      const intent = await tx.paymentIntent.findUnique({ where: { id: m.intentId } });
      if (!intent || intent.companyId !== till.companyId || intent.status !== "captured" || intent.method !== m.method || !intent.amount.eq(m.amount) || intent.providerRef !== m.reference) unverified.push(m.intentId);
    }
    const products = await tx.product.findMany({ where: { id: { in: p.lines.map((l) => l.productId) } } });
    const info = new Map(products.map((x) => [x.id, { stocked: x.isStocked, cost: x.unitCost, track: x.trackExpiry }]));
    await tx.sale.create({
      data: {
        id: p.saleId, tenantId: till.tenantId, companyId: till.companyId, branchId: till.branchId, locationId: till.locationId,
        tillId: till.id, terminalSeq: BigInt(ev.seq), idempotencyKey: ev.idempotencyKey, receiptNo: p.receiptNo, cashierId: p.cashierId,
        sessionId: p.sessionId ?? null, bundleVersion: p.bundleVersion ?? null,
        occurredAt: new Date(ev.occurredAt), currency: p.currency,
        subtotal: p.subtotal, taxTotal: p.taxTotal, total: p.total, flags: [],
        lines: { create: p.lines.map((l) => ({ id: uuidv7(), lineNo: l.lineNo, productId: l.productId, sku: l.sku, name: l.name, unit: l.unit, quantity: l.quantity, unitPrice: l.unitPrice, taxCode: l.taxCode, taxRate: l.taxRate, lineTotal: l.lineTotal })) },
        payments: { create: p.payments.map((m) => (m.method === "cash" ? { id: uuidv7(), method: m.method, amount: m.amount, tendered: m.tendered, change: m.change } : { id: uuidv7(), method: m.method, amount: m.amount, tendered: m.amount, change: "0", intentId: m.intentId, reference: m.reference })) },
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
      // Batch-tracked products are consumed earliest-expiry-first (FEFO, M06-R03); anything beyond the batches on hand is an oversell with no batch.
      const allocs = pi?.track ? await this.allocateFefo(tx, till.locationId, l.productId, l.quantity) : [{ batchId: null as string | null, quantity: l.quantity }];
      for (const [i, a] of allocs.entries()) {
        await tx.stockMovement.create({
          data: {
            id: uuidv7(), tenantId: till.tenantId, companyId: till.companyId, branchId: till.branchId, locationId: till.locationId,
            productId: l.productId, batchId: a.batchId, quantity: `-${a.quantity}`, unit: l.unit, unitCost, movementType: "sale", sourceType: "sale", sourceId: p.saleId,
            idempotencyKey: pi?.track ? `${ev.idempotencyKey}:${l.lineNo}:${i}` : `${ev.idempotencyKey}:${l.lineNo}`, occurredAt: new Date(ev.occurredAt),
          },
        });
        costLines.push({ quantity: a.quantity, unitCost });
      }
      const bal = await tx.$queryRaw<{ quantity: Prisma.Decimal }[]>`
        SELECT COALESCE(SUM(quantity),0) AS quantity FROM stock_movement WHERE product_id = ${l.productId}::uuid AND location_id = ${till.locationId}::uuid`;
      if (bal[0] && bal[0].quantity.lt(0)) oversold.push(l.productId);
    }
    await postJournal(tx, till, postSale({ total: p.total, taxTotal: p.taxTotal, cost: costOf(costLines), tenders: p.payments.map((m) => ({ method: m.method, amount: m.amount })) }), { type: "sale", id: p.saleId }, new Date(ev.occurredAt));
    await tx.stockReservation.updateMany({ where: { saleId: p.saleId, consumedAt: null }, data: { consumedAt: new Date() } });
    await tx.outboxEvent.create({ data: { id: uuidv7(), aggregate: "sale", eventType: "sale.accepted", payload: { saleId: p.saleId } } });
    if (oversold.length) {
      await tx.syncConflict.create({ data: { id: uuidv7(), tillId: till.id, kind: "OVERSOLD", details: { saleId: p.saleId, productIds: oversold } } });
    }
    const flags = oversold.length ? ["OVERSOLD"] : [];
    if (unverified.length) {
      // The goods have left: accept the sale but make a human look at a payment we cannot confirm as captured.
      await tx.syncConflict.create({ data: { id: uuidv7(), tillId: till.id, kind: "PAYMENT_UNVERIFIED", details: { saleId: p.saleId, intentIds: unverified } } });
      flags.push("PAYMENT_UNVERIFIED");
    }
    if (await this.revokedBefore(tx, till, p.cashierId, new Date(ev.occurredAt), { saleId: p.saleId })) flags.push("REVOKED_CREDENTIAL");
    return flags;
  }

  /** ADR 004: a sale by a cashier whose credential was revoked before the sale is not rejected (the goods left) but is flagged for review. */
  private async revokedBefore(tx: Prisma.TransactionClient, till: TillRow, cashierId: string, at: Date, ref: Prisma.InputJsonObject): Promise<boolean> {
    if (!/^[0-9a-f-]{36}$/i.test(cashierId)) return false;
    const c = await tx.cashier.findFirst({ where: { id: cashierId, companyId: till.companyId } });
    if (!c?.revokedAt || c.revokedAt >= at) return false;
    await tx.syncConflict.create({ data: { id: uuidv7(), tillId: till.id, kind: "REVOKED_CREDENTIAL", details: { ...ref, cashierId, revokedAt: c.revokedAt.toISOString() } } });
    return true;
  }

  private async acceptSessionOpened(tx: Prisma.TransactionClient, till: TillRow, ev: Extract<TillEvent, { eventType: "session.opened" }>): Promise<string[]> {
    const p = ev.payload;
    await tx.tillSession.create({ data: { id: p.sessionId, tenantId: till.tenantId, companyId: till.companyId, branchId: till.branchId, locationId: till.locationId, tillId: till.id, cashierId: p.cashierId, openedAt: new Date(ev.occurredAt), openingFloat: p.openingFloat, bundleVersion: p.bundleVersion ?? null, idempotencyKey: ev.idempotencyKey } });
    return [];
  }

  private async acceptCashMoved(tx: Prisma.TransactionClient, till: TillRow, ev: Extract<TillEvent, { eventType: "session.cash_moved" }>): Promise<string[]> {
    const p = ev.payload;
    const sess = await tx.tillSession.findUnique({ where: { id: p.sessionId } });
    if (!sess || sess.tillId !== till.id) throw new BusinessReject("SESSION_NOT_FOUND", `Session ${p.sessionId} is unknown for this till`);
    await tx.tillCashMovement.create({ data: { id: p.movementId, sessionId: p.sessionId, tillId: till.id, cashierId: p.cashierId, direction: p.direction, amount: p.amount, reason: p.reason, approvedBy: p.approvedBy ?? null, occurredAt: new Date(ev.occurredAt), idempotencyKey: ev.idempotencyKey } });
    return [];
  }

  /** Expected cash is recomputed here from what was actually synced; the ledger uses the server's figure, not the till's claim. */
  private async acceptSessionClosed(tx: Prisma.TransactionClient, till: TillRow, ev: Extract<TillEvent, { eventType: "session.closed" }>): Promise<string[]> {
    const p = ev.payload;
    const sess = await tx.tillSession.findUnique({ where: { id: p.sessionId } });
    if (!sess || sess.tillId !== till.id) throw new BusinessReject("SESSION_NOT_FOUND", `Session ${p.sessionId} is unknown for this till`);
    const sales = await tx.sale.findMany({ where: { sessionId: p.sessionId }, include: { payments: true } });
    const refunds = await tx.saleRefund.findMany({ where: { sessionId: p.sessionId } });
    const moves = await tx.tillCashMovement.findMany({ where: { sessionId: p.sessionId } });
    let expected = new Prisma.Decimal(sess.openingFloat);
    for (const s of sales) for (const pay of s.payments) if (pay.method === "cash") expected = expected.plus(pay.amount);
    for (const r of refunds) expected = expected.minus(r.total);
    for (const m of moves) expected = m.direction === "in" ? expected.plus(m.amount) : expected.minus(m.amount);
    const variance = new Prisma.Decimal(p.counted).minus(expected);
    await tx.tillSessionClose.create({ data: { sessionId: p.sessionId, closedAt: new Date(ev.occurredAt), cashierId: p.cashierId, counted: p.counted, expectedClaimed: p.expectedClaimed, expected, variance, idempotencyKey: ev.idempotencyKey } });
    const draft = postCashVariance({ variance: variance.toFixed(4) });
    if (draft) await postJournal(tx, till, draft, { type: "till_session", id: p.sessionId }, new Date(ev.occurredAt));
    return new Prisma.Decimal(p.expectedClaimed).eq(expected) ? [] : ["EXPECTED_MISMATCH"];
  }

  /** Splits a sale quantity over batches with stock, earliest expiry first (nulls last). The remainder, if any, has no batch. */
  private async allocateFefo(tx: Prisma.TransactionClient, locationId: string, productId: string, quantity: string): Promise<Array<{ batchId: string | null; quantity: string }>> {
    const rows = await tx.$queryRaw<{ batch_id: string; quantity: Prisma.Decimal }[]>`
      SELECT batch_id, quantity FROM reporting.v_batch_balance
      WHERE product_id = ${productId}::uuid AND location_id = ${locationId}::uuid AND quantity > 0
      ORDER BY expiry_date ASC NULLS LAST, lot_code ASC`;
    let left = new Prisma.Decimal(quantity);
    const out: Array<{ batchId: string | null; quantity: string }> = [];
    for (const r of rows) {
      if (left.lte(0)) break;
      const take = Prisma.Decimal.min(left, r.quantity);
      out.push({ batchId: r.batch_id, quantity: take.toFixed(6) });
      left = left.minus(take);
    }
    if (left.gt(0)) out.push({ batchId: null, quantity: left.toFixed(6) });
    return out;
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
        sessionId: p.sessionId ?? null, bundleVersion: p.bundleVersion ?? null, approvedBy: p.approvedBy ?? null,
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
      // Returned goods go back to the batches the sale took them from (traceability), up to what each batch gave and has not already got back.
      const took = origMovements.filter((m) => m.productId === l.productId && m.batchId);
      const returns: Array<{ batchId: string | null; quantity: string }> = [];
      if (took.length) {
        const back = await tx.$queryRaw<{ batch_id: string; q: Prisma.Decimal }[]>`
          SELECT batch_id, SUM(quantity) AS q FROM stock_movement
          WHERE source_type = 'refund' AND batch_id IS NOT NULL AND product_id = ${l.productId}::uuid
            AND source_id IN (SELECT id FROM sale_refund WHERE original_sale_id = ${original.id}::uuid) GROUP BY batch_id`;
        const returned = new Map(back.map((b) => [b.batch_id, b.q]));
        let left = new Prisma.Decimal(l.quantity);
        for (const m of took) {
          const room = m.quantity.abs().minus(returned.get(m.batchId!) ?? 0);
          if (left.lte(0) || room.lte(0)) continue;
          const take = Prisma.Decimal.min(left, room);
          returns.push({ batchId: m.batchId, quantity: take.toFixed(6) });
          left = left.minus(take);
        }
        if (left.gt(0)) returns.push({ batchId: null, quantity: left.toFixed(6) });
      } else returns.push({ batchId: null, quantity: l.quantity });
      for (const [i, a] of returns.entries()) {
        await tx.stockMovement.create({
          data: {
            id: uuidv7(), tenantId: till.tenantId, companyId: till.companyId, branchId: till.branchId, locationId: till.locationId,
            productId: l.productId, batchId: a.batchId, quantity: a.quantity, unit: sold.unit, unitCost, movementType: "sale_return", sourceType: "refund", sourceId: p.refundId,
            idempotencyKey: took.length ? `${ev.idempotencyKey}:${l.lineNo}:${i}` : `${ev.idempotencyKey}:${l.lineNo}`, occurredAt: new Date(ev.occurredAt),
          },
        });
        costLines.push({ quantity: a.quantity, unitCost });
      }
    }
    await postJournal(tx, till, postRefund({ total: p.total, taxTotal: p.taxTotal, cost: costOf(costLines) }), { type: "refund", id: p.refundId }, new Date(ev.occurredAt));
    await tx.outboxEvent.create({ data: { id: uuidv7(), aggregate: "refund", eventType: "refund.accepted", payload: { refundId: p.refundId } } });
    return (await this.revokedBefore(tx, till, p.cashierId, new Date(ev.occurredAt), { refundId: p.refundId })) ? ["REVOKED_CREDENTIAL"] : [];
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
