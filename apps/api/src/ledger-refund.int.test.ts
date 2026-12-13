import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { Prisma, PrismaClient } from "@prisma/client";
import { uuidv7 } from "@mercanta/domain";
import { admin, boot, catalogue, IDS, post, refundEvent, reserve, resetDb, saleEvent, type Booted, type CatItem } from "./test-helpers.js";

let b: Booted;
let prisma: PrismaClient;
const get = (p: string) => request(b.app.getHttpServer()).get(`/api/v1${p}`).set(admin).expect(200);
let items: Record<string, CatItem>;

beforeAll(async () => { b = await boot(); prisma = b.prisma; });
afterAll(async () => { await b.close(); });
beforeEach(async () => {
  await resetDb(prisma);
  const cat = await catalogue(b.app);
  items = Object.fromEntries(cat.map((c) => [c.sku, c]));
});

/** Every journal entry in the database balances, and so does the whole trial balance. */
async function assertLedgerBalanced() {
  const unbalanced = await prisma.$queryRaw<{ entry_id: string }[]>`SELECT entry_id FROM journal_line GROUP BY entry_id HAVING SUM(debit) <> SUM(credit)`;
  expect(unbalanced).toHaveLength(0);
  const tb = (await get("/admin/trial-balance")).body;
  expect(tb.balanced).toBe(true);
  expect(tb.totalDebit).toBe(tb.totalCredit);
  return tb;
}
const acct = (tb: { rows: { code: string; balance: string }[] }, code: string) => tb.rows.find((r) => r.code === code)!.balance;

describe("(c) double entry balances after every posting type", () => {
  it("opening, sale, partial refund, remaining refund, adjustment loss/gain, oversell reconciliation", async () => {
    // opening stock (seed) is already posted
    let tb = await assertLedgerBalanced();
    const types = async () => (await prisma.journalEntry.findMany({ select: { postingType: true } })).map((e) => e.postingType);
    expect(new Set(await types())).toEqual(new Set(["opening"]));

    const openingInventory = acct(tb, "1300");
    const sale = saleEvent(IDS.till1, 1, items["RICE-5KG"]!, "2") as Extract<ReturnType<typeof saleEvent>, { eventType: "sale.completed" }>;
    expect((await post(b.app, IDS.till1, [sale]).expect(201)).body.results[0].outcome).toBe("accepted");
    tb = await assertLedgerBalanced();
    expect(acct(tb, "1010")).toBe("13000.0000"); // cash in: 2 x 6500
    expect(acct(tb, "4000")).toBe("-13000.0000"); // revenue (credit balance), VAT 0 for category A
    expect(acct(tb, "5000")).toBe("9100.0000"); // COGS 2 x 4550
    expect(dec(acct(tb, "1300")).toString()).toBe(dec(openingInventory).minus("9100").toString());

    const r1 = refundEvent(IDS.till1, 2, sale, [{ lineNo: 1, quantity: "1" }]);
    expect((await post(b.app, IDS.till1, [r1]).expect(201)).body.results[0].outcome).toBe("accepted");
    tb = await assertLedgerBalanced();
    expect(acct(tb, "1010")).toBe("6500.0000");
    expect(acct(tb, "5000")).toBe("4550.0000");

    const r2 = refundEvent(IDS.till1, 3, sale, [{ lineNo: 1, quantity: "1" }], new Map([[1, { quantity: "1", amount: "6500" }]]));
    expect((await post(b.app, IDS.till1, [r2]).expect(201)).body.results[0].outcome).toBe("accepted");
    tb = await assertLedgerBalanced();
    expect(acct(tb, "1010")).toBe("0.0000");
    expect(acct(tb, "4000")).toBe("0.0000");
    expect(acct(tb, "5000")).toBe("0.0000");
    expect(dec(acct(tb, "1300")).toString()).toBe(dec(openingInventory).toString()); // goods are back at the same cost

    // adjustment loss and gain through the admin API
    await request(b.app.getHttpServer()).post("/api/v1/admin/stock/adjustments").set(admin).send({ productId: items["SODA-500ML"]!.productId, quantity: "-3", reason: "damaged" }).expect(201);
    tb = await assertLedgerBalanced();
    expect(acct(tb, "5100")).toBe("1260.0000"); // 3 x 420
    await request(b.app.getHttpServer()).post("/api/v1/admin/stock/adjustments").set(admin).send({ productId: items["SODA-500ML"]!.productId, quantity: "1", reason: "found" }).expect(201);
    await assertLedgerBalanced();

    // oversell + reconciliation
    const last = items["LAST-ONE"]!;
    await post(b.app, IDS.till1, [saleEvent(IDS.till1, 4, last, "1")]).expect(201);
    const o = await post(b.app, IDS.till2, [saleEvent(IDS.till2, 1, last, "1")]).expect(201);
    expect(o.body.results[0].flags).toEqual(["OVERSOLD"]);
    const conflict = (await get("/admin/conflicts")).body.find((c: { kind: string }) => c.kind === "OVERSOLD");
    const res = await request(b.app.getHttpServer()).post(`/api/v1/admin/conflicts/${conflict.id}/resolve`).set(admin).expect(201);
    expect(res.body.adjustmentMovements).toHaveLength(1);
    const again = await request(b.app.getHttpServer()).post(`/api/v1/admin/conflicts/${conflict.id}/resolve`).set(admin).expect(201);
    expect(again.body.alreadyResolved).toBe(true);
    const bal = (await get("/admin/stock/balances")).body.find((x: { sku: string }) => x.sku === "LAST-ONE");
    expect(bal.quantity).toBe("0.000000");
    await assertLedgerBalanced();

    expect(new Set(await types())).toEqual(new Set(["opening", "sale", "refund", "adjustment"]));
  });

  it("the database itself rejects unbalanced, one-sided and empty entries and any mutation", async () => {
    const ins = (id: string, lines: Array<[number, string, string, string]>) =>
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`INSERT INTO journal_entry(id, tenant_id, company_id, branch_id, posting_type, source_type, source_id, posted_at) VALUES (${id}::uuid, ${IDS.tenant}::uuid, ${IDS.company}::uuid, ${IDS.branch}::uuid, 'adjustment', 'test', ${id}::uuid, now())`;
        for (const [n, acc, d, c] of lines) await tx.$executeRaw`INSERT INTO journal_line(id, entry_id, line_no, account_code, debit, credit) VALUES (${uuidv7()}::uuid, ${id}::uuid, ${n}, ${acc}, ${d}::numeric, ${c}::numeric)`;
      });
    await expect(ins(uuidv7(), [[1, "1010", "10", "0"], [2, "4000", "0", "9"]])).rejects.toThrow(/unbalanced/);
    await expect(ins(uuidv7(), [[1, "1010", "10", "10"], [2, "4000", "0", "0"]])).rejects.toThrow(/journal_line_one_side|check constraint/);
    await expect(ins(uuidv7(), [])).rejects.toThrow(/no lines/);
    await expect(ins(uuidv7(), [[1, "1010", "10", "0"]])).rejects.toThrow(/unbalanced|at least two/);
    await ins(uuidv7(), [[1, "1010", "10", "0"], [2, "4000", "0", "10"]]); // balanced one is fine
    await expect(prisma.$executeRawUnsafe(`UPDATE journal_line SET debit = debit + 1`)).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe(`DELETE FROM journal_entry`)).rejects.toThrow(/append-only/);
  });
});

function dec(v: string) { return new Prisma.Decimal(v); }

describe("refunds", () => {
  it("refund returns stock and cash, is idempotent, and cannot exceed what was sold (sequentially or concurrently)", async () => {
    const sale = saleEvent(IDS.till1, 1, items["SODA-500ML"]!, "3") as Extract<ReturnType<typeof saleEvent>, { eventType: "sale.completed" }>;
    await post(b.app, IDS.till1, [sale]).expect(201);
    const r1 = refundEvent(IDS.till1, 2, sale, [{ lineNo: 1, quantity: "1" }]);
    expect((await post(b.app, IDS.till1, [r1]).expect(201)).body.results[0].outcome).toBe("accepted");
    expect((await post(b.app, IDS.till1, [r1]).expect(201)).body.results[0].outcome).toBe("duplicate");
    let bal = (await get("/admin/stock/balances")).body.find((x: { sku: string }) => x.sku === "SODA-500ML");
    expect(bal.quantity).toBe("398.000000"); // 400 - 3 + 1
    const detail = (await get(`/admin/sales/${sale.payload.saleId}`)).body;
    expect(detail.refunds).toHaveLength(1);
    expect(detail.journal.map((j: { postingType: string }) => j.postingType)).toEqual(["sale", "refund"]);

    // over-refund: 3 more when only 2 remain -> rejected, dead-lettered, queue not blocked
    const bad = refundEvent(IDS.till1, 3, sale, [{ lineNo: 1, quantity: "2" }], new Map([[1, { quantity: "1", amount: "600" }]]));
    (bad.payload as { lines: { quantity: string }[] }).lines[0]!.quantity = "3.000000";
    const rb = await post(b.app, IDS.till1, [bad]).expect(201);
    expect(rb.body.results[0]).toMatchObject({ outcome: "rejected", error: { code: "REFUND_EXCEEDS_SOLD" } });
    expect(rb.body.ackedThroughSeq).toBe(3);
    bal = (await get("/admin/stock/balances")).body.find((x: { sku: string }) => x.sku === "SODA-500ML");
    expect(bal.quantity).toBe("398.000000");
    await assertLedgerBalanced();

    // two concurrent refunds of the remaining 2 units from different events: exactly one wins
    const a = refundEvent(IDS.till1, 4, sale, [{ lineNo: 1, quantity: "2" }], new Map([[1, { quantity: "1", amount: "600" }]]));
    const c = refundEvent(IDS.till1, 5, sale, [{ lineNo: 1, quantity: "2" }], new Map([[1, { quantity: "1", amount: "600" }]]));
    const [ra, rc] = await Promise.all([post(b.app, IDS.till1, [a]), post(b.app, IDS.till1, [c])]);
    const outcomes = [ra.body.results[0].outcome, rc.body.results[0].outcome].sort();
    expect(outcomes).toEqual(["accepted", "rejected"]);
    bal = (await get("/admin/stock/balances")).body.find((x: { sku: string }) => x.sku === "SODA-500ML");
    expect(bal.quantity).toBe("400.000000"); // fully refunded exactly once
    await assertLedgerBalanced();
  });

  it("rejects a refund whose original sale the server has never seen", async () => {
    const ghost = saleEvent(IDS.till1, 1, items["SALT-500G"]!, "1") as Extract<ReturnType<typeof saleEvent>, { eventType: "sale.completed" }>; // never posted
    const r = await post(b.app, IDS.till1, [refundEvent(IDS.till1, 2, ghost, [{ lineNo: 1, quantity: "1" }])]).expect(201);
    expect(r.body.results[0]).toMatchObject({ outcome: "rejected", error: { code: "REFUND_ORIGINAL_NOT_FOUND" } });
  });
});

describe("stock reservations (ADR 012)", () => {
  it("(a, online) two tills reserve the last unit concurrently: exactly one succeeds, the other is refused with what is available", async () => {
    const last = items["LAST-ONE"]!;
    const [a, c] = await Promise.all([
      reserve(b.app, IDS.till1, uuidv7(), [{ productId: last.productId, quantity: "1" }]),
      reserve(b.app, IDS.till2, uuidv7(), [{ productId: last.productId, quantity: "1" }]),
    ]);
    expect([a.status, c.status].sort()).toEqual([201, 409]);
    const refused = a.status === 409 ? a : c;
    expect(refused.body).toMatchObject({ code: "INSUFFICIENT_STOCK", items: [{ productId: last.productId, available: "0.000000", requested: "1.000000" }] });
  });

  it("is idempotent per sale, is consumed by the sale, expires, and can be released", async () => {
    const last = items["LAST-ONE"]!;
    const saleId = uuidv7();
    await reserve(b.app, IDS.till1, saleId, [{ productId: last.productId, quantity: "1" }]).expect(201);
    await reserve(b.app, IDS.till1, saleId, [{ productId: last.productId, quantity: "1" }]).expect(201); // retry of the same sale
    await reserve(b.app, IDS.till2, uuidv7(), [{ productId: last.productId, quantity: "1" }]).expect(409);
    // expiry frees the unit
    await prisma.$executeRaw`UPDATE stock_reservation SET expires_at = now() - interval '1 minute' WHERE sale_id = ${saleId}::uuid`;
    const other = uuidv7();
    await reserve(b.app, IDS.till2, other, [{ productId: last.productId, quantity: "1" }]).expect(201);
    // release frees it too
    await request(b.app.getHttpServer()).delete(`/api/v1/sync/terminals/${IDS.till2}/reservations/${other}`).set({ authorization: "Bearer dev-till-token-2" }).expect(200);
    await reserve(b.app, IDS.till1, uuidv7(), [{ productId: last.productId, quantity: "1" }]).expect(201);
    // a sale consumes its reservation
    const sid = uuidv7();
    await reserve(b.app, IDS.till1, sid, [{ productId: items["SALT-500G"]!.productId, quantity: "2" }]).expect(201);
    const ev = saleEvent(IDS.till1, 1, items["SALT-500G"]!, "2");
    (ev.payload as { saleId: string }).saleId = sid;
    await post(b.app, IDS.till1, [ev]).expect(201);
    const row = await prisma.stockReservation.findFirstOrThrow({ where: { saleId: sid } });
    expect(row.consumedAt).not.toBeNull();
  });

  it("is all-or-nothing and reports every short item", async () => {
    const r = await reserve(b.app, IDS.till1, uuidv7(), [{ productId: items["SALT-500G"]!.productId, quantity: "1" }, { productId: items["LAST-ONE"]!.productId, quantity: "5" }]);
    expect(r.status).toBe(409);
    expect(r.body.items).toHaveLength(1);
    expect(await prisma.stockReservation.count()).toBe(0);
  });

  it("stock snapshot gives on-hand per product and the till count for offline shares", async () => {
    const r = await request(b.app.getHttpServer()).get(`/api/v1/sync/terminals/${IDS.till1}/stock`).set({ authorization: "Bearer dev-till-token-1" }).expect(200);
    expect(r.body.tillCount).toBe(2);
    expect(r.body.items.find((i: { productId: string }) => i.productId === items["LAST-ONE"]!.productId).onHand).toBe("1.000000");
  });
});
