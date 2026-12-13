import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { EventBatchSchema, type CatalogueDelta, type EventBatchResult, type EventResult, type TillEvent } from "@mercanta/contracts";
import { uuidv7 } from "@mercanta/domain";
import { PrismaService } from "../prisma.service.js";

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
        async (tx) => {
          const products = await tx.product.findMany({ where: { id: { in: p.lines.map((l) => l.productId) } } });
          const stocked = new Map(products.map((x) => [x.id, x.isStocked]));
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
          for (const l of p.lines) {
            if (stocked.get(l.productId) === false) continue;
            // Serialise per product so concurrent tills cannot both see "one left" (ADR 012).
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${l.productId}))`;
            await tx.stockMovement.create({
              data: {
                id: uuidv7(), tenantId: till.tenantId, companyId: till.companyId, branchId: till.branchId, locationId: till.locationId,
                productId: l.productId, quantity: `-${l.quantity}`, unit: l.unit, movementType: "sale", sourceType: "sale", sourceId: p.saleId,
                idempotencyKey: `${ev.idempotencyKey}:${l.lineNo}`, occurredAt: new Date(ev.occurredAt),
              },
            });
            const bal = await tx.$queryRaw<{ quantity: Prisma.Decimal }[]>`
              SELECT COALESCE(SUM(quantity),0) AS quantity FROM stock_movement WHERE product_id = ${l.productId}::uuid AND location_id = ${till.locationId}::uuid`;
            if (bal[0] && bal[0].quantity.lt(0)) oversold.push(l.productId);
          }
          await tx.outboxEvent.create({ data: { id: uuidv7(), aggregate: "sale", eventType: "sale.accepted", payload: { saleId: p.saleId } } });
          if (oversold.length) {
            await tx.syncConflict.create({ data: { id: uuidv7(), tillId: till.id, kind: "OVERSOLD", details: { saleId: p.saleId, productIds: oversold } } });
          }
          return oversold.length ? ["OVERSOLD"] : [];
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15000 },
      );
      if (flags.length) {
        // Flags are metadata on an append-only sale; recorded in sync_conflict above, surfaced in the API.
      }
      return { idempotencyKey: ev.idempotencyKey, outcome: "accepted", ...(flags.length ? { flags } : {}) };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        return { idempotencyKey: ev.idempotencyKey, outcome: "duplicate" };
      }
      throw e; // infrastructure failure: surface as 5xx so the till retries; nothing was committed
    }
  }

  private async deadLetter(tillId: string, kind: string, details: Prisma.InputJsonValue) {
    await this.prisma.syncConflict.create({ data: { id: uuidv7(), tillId, kind, details } });
  }

  async status(till: TillRow) {
    const t = await this.prisma.till.findUniqueOrThrow({ where: { id: till.id } });
    return { ackedThroughSeq: Number(t.lastAckedSeq), serverTime: new Date().toISOString() };
  }
}
