import "reflect-metadata";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { RWF, priceSale, settleCash, uuidv7, idempotencyKey } from "@mercanta/domain";
import type { TillEvent } from "@mercanta/contracts";
import { AppModule } from "./app.module.js";
import { DEV_TILL_TOKENS, IDS, seedDemo } from "./seed.js";

let app: INestApplication;
let prisma: PrismaClient;
const admin = { "x-api-key": "dev-admin-key" };
const bearer = (till: string) => ({ authorization: `Bearer ${DEV_TILL_TOKENS[till]}` });

async function catalogue(till = IDS.till1) {
  const r = await request(app.getHttpServer()).get(`/api/v1/sync/terminals/${till}/catalogue`).set(bearer(till)).expect(200);
  return r.body.products as Array<{ productId: string; sku: string; name: string; unit: string; taxCode: string; taxRate: string; unitPrice: string }>;
}

function saleEvent(tillId: string, seq: number, item: { productId: string; sku: string; name: string; unit: string; taxCode: string; taxRate: string; unitPrice: string }, qty: string): TillEvent {
  const priced = priceSale([{ item, quantity: qty }], RWF);
  const pay = settleCash(priced.total, "100000", RWF);
  return {
    eventType: "sale.completed", eventId: uuidv7(), idempotencyKey: idempotencyKey(tillId, seq), seq, occurredAt: new Date().toISOString(),
    payload: { saleId: uuidv7(), tillId, cashierId: "c1", receiptNo: `T-${seq}`, currency: "RWF", ...priced, payments: [pay] },
  };
}
const post = (till: string, events: TillEvent[]) =>
  request(app.getHttpServer()).post(`/api/v1/sync/terminals/${till}/events`).set(bearer(till)).send({ events });

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix("api/v1");
  await app.init();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});
beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE payment_event, payment_intent, audit_event, stocktake_line, stocktake, goods_receipt_line, goods_receipt, batch, supplier, till_cash_movement, till_session_close, till_session, cashier, fiscal_document, journal_line, journal_entry, sale_refund_line, sale_refund, stock_reservation, sale, sale_line, sale_payment, stock_movement, outbox_event, sync_conflict, barcode, product, till, tax_category, location, branch, company, tenant CASCADE`);
  await seedDemo(prisma);
});

describe("sync ingestion", () => {
  it("accepts a sale: stores the snapshot, writes the stock ledger, and the admin API shows both", async () => {
    const rice = (await catalogue()).find((p) => p.sku === "RICE-5KG")!;
    const ev = saleEvent(IDS.till1, 1, rice, "2");
    const res = await post(IDS.till1, [ev]).expect(201);
    expect(res.body.results[0].outcome).toBe("accepted");
    expect(res.body.ackedThroughSeq).toBe(1);

    const list = await request(app.getHttpServer()).get("/api/v1/admin/sales").set(admin).expect(200);
    expect(list.body).toHaveLength(1);
    const detail = await request(app.getHttpServer()).get(`/api/v1/admin/sales/${ev.payload.saleId}`).set(admin).expect(200);
    expect(detail.body.total).toBe("13000.0000");
    expect(detail.body.lines[0]).toMatchObject({ sku: "RICE-5KG", name: "Rice 5kg", unit: "pc", quantity: "2.000000", unitPrice: "6500.0000" });
    expect(detail.body.movements).toHaveLength(1);
    expect(detail.body.movements[0]).toMatchObject({ quantity: "-2.000000", type: "sale" });
    expect(detail.body.fiscalStatus).toBe("acknowledged");

    const bal = await request(app.getHttpServer()).get("/api/v1/admin/stock/balances").set(admin).expect(200);
    expect(bal.body.find((b: { sku: string }) => b.sku === "RICE-5KG").quantity).toBe("118.000000"); // 120 - 2
  });

  it("(b) duplicate sync submission creates exactly one sale and one set of movements", async () => {
    const soda = (await catalogue()).find((p) => p.sku === "SODA-500ML")!;
    const ev = saleEvent(IDS.till1, 1, soda, "3");
    const first = await post(IDS.till1, [ev]).expect(201);
    const second = await post(IDS.till1, [ev]).expect(201);
    const third = await post(IDS.till1, [ev, ev]).expect(201); // even duplicated inside one batch
    expect(first.body.results[0].outcome).toBe("accepted");
    expect(second.body.results[0].outcome).toBe("duplicate");
    expect(third.body.results.map((r: { outcome: string }) => r.outcome)).toEqual(["duplicate", "duplicate"]);
    expect(await prisma.sale.count()).toBe(1);
    expect(await prisma.stockMovement.count({ where: { movementType: "sale" } })).toBe(1);
    expect(await prisma.outboxEvent.count()).toBe(1);
    expect(second.body.ackedThroughSeq).toBe(1);
  });

  it("is resumable: a gap holds the cursor, filling it advances it", async () => {
    const salt = (await catalogue()).find((p) => p.sku === "SALT-500G")!;
    const e1 = saleEvent(IDS.till1, 1, salt, "1");
    const e2 = saleEvent(IDS.till1, 2, salt, "1");
    const e3 = saleEvent(IDS.till1, 3, salt, "1");
    const r1 = await post(IDS.till1, [e1, e3]).expect(201); // out of order: 2 missing
    expect(r1.body.ackedThroughSeq).toBe(1);
    const r2 = await post(IDS.till1, [e2, e3]).expect(201); // till resends from cursor+1
    expect(r2.body.results.map((r: { outcome: string }) => r.outcome)).toEqual(["accepted", "duplicate"]);
    expect(r2.body.ackedThroughSeq).toBe(3);
    expect(await prisma.sale.count()).toBe(3);
  });

  it("(a, server side) two tills selling the last unit: both receipts exist, exactly one is flagged OVERSOLD, balance goes to -1", async () => {
    const last = (await catalogue()).find((p) => p.sku === "LAST-ONE")!;
    const [a, b] = await Promise.all([
      post(IDS.till1, [saleEvent(IDS.till1, 1, last, "1")]),
      post(IDS.till2, [saleEvent(IDS.till2, 1, last, "1")]),
    ]);
    const flags = [...a.body.results, ...b.body.results].flatMap((r: { flags?: string[] }) => r.flags ?? []);
    expect(flags).toEqual(["OVERSOLD"]);
    const conflicts = await prisma.syncConflict.findMany({ where: { kind: "OVERSOLD" } });
    expect(conflicts).toHaveLength(1);
    const bal = await request(app.getHttpServer()).get("/api/v1/admin/stock/balances").set(admin).expect(200);
    expect(bal.body.find((x: { sku: string }) => x.sku === "LAST-ONE").quantity).toBe("-1.000000");
  });

  it("dead-letters an event whose key does not match its till/seq, and does not block the queue", async () => {
    const salt = (await catalogue()).find((p) => p.sku === "SALT-500G")!;
    const bad = saleEvent(IDS.till1, 1, salt, "1");
    bad.idempotencyKey = "someone-else:1";
    const good = saleEvent(IDS.till1, 2, salt, "1");
    const r = await post(IDS.till1, [bad, good]).expect(201);
    expect(r.body.results.map((x: { outcome: string }) => x.outcome)).toEqual(["rejected", "accepted"]);
    expect(r.body.ackedThroughSeq).toBe(2);
    expect(await prisma.syncConflict.count({ where: { kind: "INVALID_EVENT" } })).toBe(1);
  });

  it("rejects a malformed batch without processing or acking anything", async () => {
    const res = await request(app.getHttpServer()).post(`/api/v1/sync/terminals/${IDS.till1}/events`).set(bearer(IDS.till1)).send({ events: [{ nope: true }] }).expect(201);
    expect(res.body.results[0]).toMatchObject({ outcome: "rejected", error: { code: "INVALID_BATCH" } });
    expect(res.body.ackedThroughSeq).toBe(0);
  });
});

describe("security and immutability", () => {
  it("requires the till's own device token and the admin key", async () => {
    await request(app.getHttpServer()).get(`/api/v1/sync/terminals/${IDS.till1}/catalogue`).expect(401);
    await request(app.getHttpServer()).get(`/api/v1/sync/terminals/${IDS.till1}/catalogue`).set(bearer(IDS.till2)).expect(401);
    await request(app.getHttpServer()).get("/api/v1/admin/sales").expect(401);
  });
  it("sales and stock movements are append-only at the database level", async () => {
    const rice = (await catalogue()).find((p) => p.sku === "RICE-5KG")!;
    await post(IDS.till1, [saleEvent(IDS.till1, 1, rice, "1")]).expect(201);
    await expect(prisma.$executeRawUnsafe(`UPDATE sale SET total = 1`)).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe(`DELETE FROM stock_movement`)).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe(`UPDATE sale_line SET quantity = 9`)).rejects.toThrow(/append-only/);
  });
  it("catalogue delta only returns products changed since the cursor", async () => {
    const full = await request(app.getHttpServer()).get(`/api/v1/sync/terminals/${IDS.till1}/catalogue`).set(bearer(IDS.till1)).expect(200);
    const delta = await request(app.getHttpServer()).get(`/api/v1/sync/terminals/${IDS.till1}/catalogue?since=${encodeURIComponent(full.body.cursor)}`).set(bearer(IDS.till1)).expect(200);
    expect(full.body.products.length).toBeGreaterThan(10);
    expect(delta.body.products).toHaveLength(0);
  });
});
