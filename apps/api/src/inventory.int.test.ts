import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { admin, boot, catalogue, IDS, post, refundEvent, resetDb, saleEvent, type Booted, type CatItem } from "./test-helpers.js";

let b: Booted;
let rice: CatItem;
let soda: CatItem;
const api = () => request(b.app.getHttpServer());
const get = (p: string) => api().get(`/api/v1${p}`).set(admin).expect(200);
const send = (m: "post" | "patch", p: string, body: object, code: number) => api()[m](`/api/v1${p}`).set(admin).send(body).expect(code);
const tb = async () => (await get("/admin/trial-balance")).body;
const bal = (t: { rows: { code: string; balance: string }[] }, code: string) => t.rows.find((r) => r.code === code)?.balance ?? "0.0000";
const onHand = async (sku: string) => (await get("/admin/products")).body.find((p: { sku: string }) => p.sku === sku).onHand;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => { b = await boot(); });
afterAll(async () => { await b.close(); });
beforeEach(async () => {
  await resetDb(b.prisma);
  const cat = await catalogue(b.app);
  rice = cat.find((c) => c.sku === "RICE-5KG")!;
  soda = cat.find((c) => c.sku === "SODA-500ML")!;
});

describe("goods receipt", () => {
  it("adds stock, moves weighted-average cost, posts Dr Inventory / Cr GRNI, audits, and replays idempotently", async () => {
    const before = await tb();
    const oh0 = Number(await onHand("RICE-5KG")); // seed: 120 at 70% of 6500 = 4550
    const sup = (await send("post", "/admin/suppliers", { name: "Agro Ltd", tin: "100000000" }, 201)).body;
    const body = { supplierId: sup.id, reference: "INV-001", idempotencyKey: "grn-test-1", lines: [{ productId: rice.productId, quantity: "120", unitCost: "5550" }] };
    const r = (await send("post", "/admin/goods-receipts", body, 201)).body;
    expect(r.total).toBe("666000.0000");
    expect(Number(await onHand("RICE-5KG"))).toBe(oh0 + 120);
    const p = (await get("/admin/products")).body.find((x: { sku: string }) => x.sku === "RICE-5KG");
    expect(p.unitCost).toBe("5050.0000"); // (120*4550 + 120*5550) / 240
    const after = await tb();
    expect(after.balanced).toBe(true);
    expect(bal(after, "2000")).toBe("-666000.0000"); // GRNI credit
    expect(Number(bal(after, "1300")) - Number(bal(before, "1300"))).toBe(666000);
    const replay = (await send("post", "/admin/goods-receipts", body, 201)).body;
    expect(replay.replay).toBe(true);
    expect(Number(await onHand("RICE-5KG"))).toBe(oh0 + 120); // not doubled
    const audit = (await get("/admin/audit?entityType=goods_receipt")).body;
    expect(audit[0]).toMatchObject({ action: "goods_receipt.create", actor: "admin-key" });
  });
  it("validates input and requires lot and expiry for expiry-tracked products", async () => {
    await send("post", "/admin/goods-receipts", { reference: "x", lines: [] }, 400);
    await send("post", "/admin/goods-receipts", { reference: "x", lines: [{ productId: rice.productId, quantity: "0", unitCost: "1" }] }, 400);
    await send("post", "/admin/goods-receipts", { reference: "x", lines: [{ productId: rice.productId, quantity: "1", unitCost: "-1" }] }, 400);
    await send("patch", `/admin/products/${soda.productId}`, { trackExpiry: true }, 200);
    const r = await send("post", "/admin/goods-receipts", { reference: "x", lines: [{ productId: soda.productId, quantity: "10", unitCost: "400" }] }, 400);
    expect(r.body.code).toBe("BATCH_REQUIRED");
    expect(await b.prisma.goodsReceipt.count()).toBe(0); // all or nothing
  });
});

describe("batches, FEFO and expiry", () => {
  it("sales take the earliest expiry first across batches, refunds go back to the same batches, and the expiry report lists near-expiry lots", async () => {
    await send("patch", `/admin/products/${soda.productId}`, { trackExpiry: true }, 200);
    await send("post", "/admin/goods-receipts", { reference: "late", lines: [{ productId: soda.productId, quantity: "10", unitCost: "400", lotCode: "L-LATE", expiryDate: day(90) }] }, 201);
    await send("post", "/admin/goods-receipts", { reference: "early", lines: [{ productId: soda.productId, quantity: "5", unitCost: "400", lotCode: "L-EARLY", expiryDate: day(10) }] }, 201);
    const lot = async () => Object.fromEntries((await b.prisma.$queryRawUnsafe<{ lot_code: string; quantity: unknown }[]>(`SELECT lot_code, quantity FROM reporting.v_batch_balance WHERE product_id = '${soda.productId}'`)).map((r) => [r.lot_code, Number(r.quantity)]));
    const sale = saleEvent(IDS.till1, 1, soda, "7");
    await post(b.app, IDS.till1, [sale]).expect(201);
    expect(await lot()).toEqual({ "L-EARLY": 0, "L-LATE": 8 }); // 5 from the early lot, 2 from the late one
    const refund = refundEvent(IDS.till1, 2, sale as never, [{ lineNo: 1, quantity: "6" }]);
    await post(b.app, IDS.till1, [refund]).expect(201);
    expect(await lot()).toEqual({ "L-EARLY": 5, "L-LATE": 9 }); // 6 returned: 5 to early (its share), 1 to late
    const near = (await get("/admin/stock/expiry?days=30")).body;
    expect(near.map((r: { lotCode: string }) => r.lotCode)).toEqual(["L-EARLY"]);
    expect(near[0]).toMatchObject({ quantity: "5.000000", expired: false });
    expect((await tb()).balanced).toBe(true);
  });
  it("a lot code cannot be reused with a different expiry", async () => {
    await send("patch", `/admin/products/${soda.productId}`, { trackExpiry: true }, 200);
    await send("post", "/admin/goods-receipts", { reference: "a", lines: [{ productId: soda.productId, quantity: "1", unitCost: "400", lotCode: "L1", expiryDate: day(30) }] }, 201);
    const r = await send("post", "/admin/goods-receipts", { reference: "b", lines: [{ productId: soda.productId, quantity: "1", unitCost: "400", lotCode: "L1", expiryDate: day(31) }] }, 400);
    expect(r.body.code).toBe("BATCH_EXPIRY_MISMATCH");
  });
});

describe("stocktake and wastage", () => {
  it("posts variance movements and the net value, leaves balances equal to the count, and is idempotent", async () => {
    const oh = Number(await onHand("RICE-5KG"));
    const body = { note: "monthly", idempotencyKey: "st-1", lines: [{ productId: rice.productId, counted: String(oh - 3) }, { productId: soda.productId, counted: await onHand("SODA-500ML") }] };
    const st = (await send("post", "/admin/stocktakes", body, 201)).body;
    expect(st.netValue).toBe("-13650.0000"); // 3 x 4550
    expect(st.lines.find((l: { productId: string }) => l.productId === rice.productId).variance).toBe("-3.000000");
    expect(Number(await onHand("RICE-5KG"))).toBe(oh - 3);
    const t = await tb();
    expect(t.balanced).toBe(true);
    expect(bal(t, "5100")).toBe("13650.0000");
    expect(((await send("post", "/admin/stocktakes", body, 201)).body).replay).toBe(true);
    expect(Number(await onHand("RICE-5KG"))).toBe(oh - 3);
    await send("post", "/admin/stocktakes", { lines: [{ productId: rice.productId, counted: "1" }, { productId: rice.productId, counted: "2" }] }, 400);
  });
  it("an exact count posts nothing; wastage uses its own movement type and is audited", async () => {
    await send("post", "/admin/stocktakes", { lines: [{ productId: rice.productId, counted: await onHand("RICE-5KG") }] }, 201);
    expect(await b.prisma.journalEntry.count({ where: { sourceType: "stocktake" } })).toBe(0);
    await send("post", "/admin/stock/adjustments", { productId: rice.productId, quantity: "-2", reason: "damaged sacks", type: "wastage" }, 201);
    expect(await b.prisma.stockMovement.count({ where: { movementType: "wastage" } })).toBe(1);
    await send("post", "/admin/stock/adjustments", { productId: rice.productId, quantity: "-2", reason: "x", type: "bogus" }, 400);
    expect((await get("/admin/audit?entityType=stock_movement")).body[0].action).toBe("stock.wastage");
  });
});

describe("valuation equals the ledger", () => {
  it("after opening, receipt, sale, refund, wastage and stocktake the valuation report equals account 1300", async () => {
    await send("post", "/admin/goods-receipts", { reference: "v", lines: [{ productId: rice.productId, quantity: "10", unitCost: "5000" }] }, 201);
    const sale = saleEvent(IDS.till1, 1, rice, "4");
    await post(b.app, IDS.till1, [sale, refundEvent(IDS.till1, 2, sale as never, [{ lineNo: 1, quantity: "1" }])]).expect(201);
    await send("post", "/admin/stock/adjustments", { productId: soda.productId, quantity: "-3", reason: "spill", type: "wastage" }, 201);
    await send("post", "/admin/stocktakes", { lines: [{ productId: rice.productId, counted: "100" }] }, 201);
    const v = (await get("/admin/stock/valuation")).body;
    expect(v.matchesLedger).toBe(true);
    expect(v.total).toBe(v.ledgerInventory);
  });
});

describe("product and price management", () => {
  it("a price change reaches the catalogue delta, is audited with before/after, and old sales keep their snapshot", async () => {
    const before = (await catalogue(b.app)).find((c) => c.sku === "RICE-5KG")!;
    expect(before.unitPrice).toBe("6500.0000");
    const cursor = (await api().get(`/api/v1/sync/terminals/${IDS.till1}/catalogue`).set({ authorization: "Bearer dev-till-token-1" })).body.cursor;
    await new Promise((r) => setTimeout(r, 15));
    await send("patch", `/admin/products/${rice.productId}`, { unitPrice: "7000" }, 200);
    const delta = (await api().get(`/api/v1/sync/terminals/${IDS.till1}/catalogue?since=${encodeURIComponent(cursor)}`).set({ authorization: "Bearer dev-till-token-1" })).body;
    expect(delta.products.map((p: { sku: string; unitPrice: string }) => [p.sku, p.unitPrice])).toEqual([["RICE-5KG", "7000.0000"]]);
    const a = (await get("/admin/audit?entityType=product")).body[0];
    expect(a.action).toBe("product.update");
    expect(a.before.unitPrice).toBe("6500.0000");
    expect(a.after.unitPrice).toBe("7000.0000");
  });
  it("creates a product with a barcode, rejects duplicates and unknown tax codes, and never accepts a typed cost", async () => {
    const mk = { sku: "NEW-1", names: { en: "New item" }, taxCode: "B", unitPrice: "1200", barcodes: ["2991111111119"] };
    await send("post", "/admin/products", mk, 201);
    await send("post", "/admin/products", mk, 409);
    await send("post", "/admin/products", { ...mk, sku: "NEW-2", barcodes: [] , taxCode: "Z" }, 400);
    await send("post", "/admin/products", { ...mk, sku: "NEW-3", unitPrice: "-5", barcodes: [] }, 400);
    const p = (await get("/admin/products")).body.find((x: { sku: string }) => x.sku === "NEW-1");
    expect(p.unitCost).toBe("0.0000");
    await send("patch", `/admin/products/${p.id}`, { unitCost: "999" } as object, 200); // unknown field ignored
    expect((await get("/admin/products")).body.find((x: { sku: string }) => x.sku === "NEW-1").unitCost).toBe("0.0000");
    await send("post", `/admin/products/${p.id}/barcodes`, { code: "2992222222228" }, 201);
    await send("post", `/admin/products/${p.id}/barcodes`, { code: "2992222222228" }, 409);
  });
});
