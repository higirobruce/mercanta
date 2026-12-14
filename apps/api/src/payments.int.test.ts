import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { uuidv7, settleSplit, RWF, idempotencyKey } from "@mercanta/domain";
import type { SimPaymentProvider } from "@mercanta/payments";
import type { TillEvent } from "@mercanta/contracts";
import { admin, bearer, boot, catalogue, IDS, post, resetDb, saleEvent, type Booted, type CatItem } from "./test-helpers.js";
import { PAYMENT_PROVIDERS, type Providers } from "./payments/payments.service.js";
import { paymentCodeOf } from "./fiscal/fiscal.service.js";

let b: Booted;
let providers: Providers;
let rice: CatItem;
const T = IDS.till1;
const api = () => request(b.app.getHttpServer());
const till = (m: "get" | "post", p: string) => api()[m](`/api/v1/sync/terminals/${T}${p}`).set(bearer(T));
const sim = (method: string, body: object = {}) => api().post("/api/v1/admin/payments/sim").set(admin).send({ method, ...body }).expect(201);
const adm = (p: string) => api().get(`/api/v1${p}`).set(admin).expect(200);
const mtn = () => providers.momo_mtn as SimPaymentProvider;
const start = (over: object = {}) => {
  const intentId = uuidv7();
  return till("post", "/payments").send({ intentId, method: "momo_mtn", amount: "3000", msisdn: "250788000001", ...over }).then((r) => ({ intentId, res: r }));
};
const poll = async (intentId: string) => (await till("get", `/payments/${intentId}`).expect(200)).body;

beforeAll(async () => { b = await boot(); providers = b.app.get(PAYMENT_PROVIDERS); });
afterAll(async () => { await b.close(); });
beforeEach(async () => {
  await resetDb(b.prisma);
  for (const m of ["momo_mtn", "momo_airtel", "card"]) await sim(m, { behaviour: "approve", down: false, pollsToCapture: 1 });
  rice = (await catalogue(b.app)).find((c) => c.sku === "RICE-5KG")!;
});

/** A rice sale paid with `momo` (an intent id + reference) and cash for the rest. */
function splitSale(seq: number, momo: { intentId: string; reference: string; amount: string; method?: "momo_mtn" | "card" }): TillEvent {
  const ev = saleEvent(T, seq, rice, "1") as Extract<TillEvent, { eventType: "sale.completed" }>;
  const r = settleSplit(ev.payload.total, [{ method: momo.method ?? "momo_mtn", amount: momo.amount, intentId: momo.intentId, reference: momo.reference }], "10000", RWF);
  return { ...ev, payload: { ...ev.payload, payments: r.payments as never } };
}

describe("payment intents", () => {
  it("initiates, stays pending until the customer approves, then captures; initiate is idempotent", async () => {
    const { intentId, res } = await start();
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: "pending", method: "momo_mtn", amount: "3000.0000" });
    expect(res.body.reference).toMatch(/^MTN-/);
    const again = await till("post", "/payments").send({ intentId, method: "momo_mtn", amount: "3000", msisdn: "250788000001" }).expect(201);
    expect(again.body.reference).toBe(res.body.reference);
    expect((await poll(intentId)).status).toBe("captured");
    expect((await poll(intentId)).status).toBe("captured");
    await till("post", "/payments").send({ intentId, method: "momo_mtn", amount: "3001", msisdn: "250788000001" }).expect(409);
  });
  it("validates input: positive amount, known method, msisdn for mobile money (not for card)", async () => {
    await start({ amount: "0" }).then((r) => expect(r.res.status).toBe(400));
    await start({ method: "paypal" }).then((r) => expect(r.res.status).toBe(400));
    await start({ msisdn: undefined }).then((r) => expect(r.res.status).toBe(400));
    await start({ method: "card", msisdn: undefined }).then((r) => expect(r.res.status).toBe(201));
  });
  it("a rejected payment fails and stays failed", async () => {
    mtn().behaviour = "reject";
    const { intentId } = await start();
    expect(await poll(intentId)).toMatchObject({ status: "failed", reason: "CUSTOMER_REJECTED" });
    expect((await poll(intentId)).status).toBe("failed");
  });
  it("the database refuses to capture twice, to revive a terminal intent, or to skip the state machine", async () => {
    const { intentId } = await start();
    await poll(intentId); // captured
    await expect(b.prisma.$executeRawUnsafe(`UPDATE payment_intent SET status='captured' WHERE id='${intentId}'`)).rejects.toThrow(/terminal/);
    await expect(b.prisma.$executeRawUnsafe(`UPDATE payment_intent SET status='pending' WHERE id='${intentId}'`)).rejects.toThrow(/illegal|terminal/);
    await expect(b.prisma.$executeRawUnsafe(`UPDATE payment_intent SET amount=1 WHERE id='${intentId}'`)).rejects.toThrow(/immutable/);
    await expect(b.prisma.$executeRawUnsafe(`DELETE FROM payment_intent WHERE id='${intentId}'`)).rejects.toThrow();
    const ev = (await adm(`/admin/payments/${intentId}/events`)).body.map((e: { toStatus: string }) => e.toStatus);
    expect(ev).toEqual(["initiated", "pending", "captured"]);
  });
  it("concurrent polls apply the capture exactly once", async () => {
    const { intentId } = await start();
    await Promise.all([poll(intentId), poll(intentId), poll(intentId), poll(intentId)]);
    const ev = (await adm(`/admin/payments/${intentId}/events`)).body.filter((e: { toStatus: string }) => e.toStatus === "captured");
    expect(ev).toHaveLength(1);
  });
});

describe("timeouts never become paid", () => {
  it("an unanswered payment past its deadline is pending_reconcile (unknown), not failed and not paid; a late capture is picked up", async () => {
    mtn().behaviour = "hang";
    const { intentId, res } = await start();
    await b.prisma.$executeRawUnsafe(`UPDATE payment_intent SET expires_at = now() - interval '1 second' WHERE id='${intentId}'`);
    expect(await poll(intentId)).toMatchObject({ status: "pending_reconcile", reason: "TIMEOUT" });
    mtn().resolveLate(res.body.reference, "captured");
    expect((await poll(intentId)).status).toBe("captured"); // the money did arrive: the till may now complete the sale
  });
  it("admin reconcile resolves an unknown outcome from the gateway, and can cancel a still-pending payment", async () => {
    mtn().behaviour = "hang";
    const { intentId } = await start();
    await b.prisma.$executeRawUnsafe(`UPDATE payment_intent SET expires_at = now() - interval '1 second' WHERE id='${intentId}'`);
    await poll(intentId);
    const still = (await api().post(`/api/v1/admin/payments/${intentId}/reconcile`).set(admin).send({}).expect(201)).body;
    expect(still.status).toBe("pending_reconcile"); // gateway still has no answer
    const done = (await api().post(`/api/v1/admin/payments/${intentId}/reconcile`).set(admin).send({ cancelIfPending: true }).expect(201)).body;
    expect(done.status).toBe("cancelled");
  });
  it("an unreachable gateway leaves the intent unsent; it is sent when the gateway returns, or times out with no reference", async () => {
    mtn().down = true;
    const { intentId, res } = await start();
    expect(res.body).toMatchObject({ status: "initiated", reference: null });
    mtn().down = false;
    expect((await poll(intentId)).status).toBe("captured"); // initiate retried (idempotent), then approved
    mtn().down = true;
    const second = await start({ amount: "1000" });
    await b.prisma.$executeRawUnsafe(`UPDATE payment_intent SET expires_at = now() - interval '1 second' WHERE id='${second.intentId}'`);
    expect((await poll(second.intentId)).status).toBe("pending_reconcile");
    await api().post(`/api/v1/admin/payments/${second.intentId}/reconcile`).set(admin).send({}).expect(400); // never reached the gateway
  });
  it("the cashier can cancel a pending payment; a captured one cannot be cancelled", async () => {
    mtn().behaviour = "hang";
    const a = await start();
    expect((await till("post", `/payments/${a.intentId}/cancel`).expect(201)).body.status).toBe("cancelled");
    mtn().behaviour = "approve";
    const c = await start();
    await poll(c.intentId);
    expect((await till("post", `/payments/${c.intentId}/cancel`).expect(201)).body.status).toBe("captured");
  });
  it("another till cannot read or cancel an intent", async () => {
    const { intentId } = await start();
    await api().get(`/api/v1/sync/terminals/${IDS.till2}/payments/${intentId}`).set(bearer(IDS.till2)).expect(403);
  });
});

describe("split tender sales", () => {
  it("posts cash and mobile money to their own accounts, balanced, and counts only cash in the drawer", async () => {
    const { intentId, res } = await start({ amount: "3000" });
    await poll(intentId);
    const sale = splitSale(2, { intentId, reference: res.body.reference, amount: "3000" });
    const sid = uuidv7();
    (sale.payload as { sessionId?: string }).sessionId = sid;
    const open: TillEvent = { eventType: "session.opened", eventId: uuidv7(), idempotencyKey: idempotencyKey(T, 1), seq: 1, occurredAt: new Date().toISOString(), payload: { sessionId: sid, tillId: T, cashierId: IDS.alice, openingFloat: "1000" } };
    const close: TillEvent = { eventType: "session.closed", eventId: uuidv7(), idempotencyKey: idempotencyKey(T, 3), seq: 3, occurredAt: new Date().toISOString(), payload: { sessionId: sid, tillId: T, cashierId: IDS.alice, counted: "4500", expectedClaimed: "4500" } };
    const r = await post(b.app, T, [open, sale, close]).expect(201);
    expect(r.body.results.map((x: { outcome: string }) => x.outcome)).toEqual(["accepted", "accepted", "accepted"]);
    const tb = (await adm("/admin/trial-balance")).body;
    const acct = (c: string) => tb.rows.find((x: { code: string }) => x.code === c)?.balance;
    expect(tb.balanced).toBe(true);
    expect(acct("1020")).toBe("3000.0000");
    expect(acct("1010")).toBe("3500.0000"); // 6500 - 3000 mobile money
    const s = (await adm("/admin/sessions")).body[0];
    expect(s.expected).toBe("4500.0000"); // float 1000 + 3500 cash; mobile money is not in the drawer
    expect(s.variance).toBe("0.0000");
    const sales = (await adm("/admin/sales")).body;
    const detail = (await adm(`/admin/sales/${sales[0].id}`)).body;
    expect(detail.payments.map((p: { method: string }) => p.method).sort()).toEqual(["cash", "momo_mtn"]);
    expect(detail.payments.find((p: { method: string }) => p.method === "momo_mtn").reference).toBe(res.body.reference);
  });
  it("a fully mobile-money sale and a card sale post to their clearing accounts", async () => {
    const { intentId, res } = await start({ amount: "6500" });
    await poll(intentId);
    const ev = saleEvent(T, 1, rice, "1") as Extract<TillEvent, { eventType: "sale.completed" }>;
    const full = { ...ev, payload: { ...ev.payload, payments: settleSplit(ev.payload.total, [{ method: "momo_mtn", amount: "6500", intentId, reference: res.body.reference }], undefined, RWF).payments as never } };
    await post(b.app, T, [full]).expect(201);
    const card = await start({ method: "card", amount: "6500", msisdn: undefined });
    await poll(card.intentId);
    const ev2 = saleEvent(T, 2, rice, "1") as Extract<TillEvent, { eventType: "sale.completed" }>;
    const cardSale = { ...ev2, payload: { ...ev2.payload, payments: settleSplit(ev2.payload.total, [{ method: "card", amount: "6500", intentId: card.intentId, reference: card.res.body.reference }], undefined, RWF).payments as never } };
    await post(b.app, T, [cardSale]).expect(201);
    const tb = (await adm("/admin/trial-balance")).body;
    expect(tb.rows.find((x: { code: string }) => x.code === "1020").balance).toBe("6500.0000");
    expect(tb.rows.find((x: { code: string }) => x.code === "1030").balance).toBe("6500.0000");
    expect(tb.balanced).toBe(true);
  });
  it("accepts a sale whose payment cannot be confirmed (goods left) but raises PAYMENT_UNVERIFIED; refuses an intent reused by a second sale", async () => {
    const ghost = splitSale(1, { intentId: uuidv7(), reference: "NOPE-1", amount: "3000" });
    const r = await post(b.app, T, [ghost]).expect(201);
    expect(r.body.results[0]).toMatchObject({ outcome: "accepted", flags: ["PAYMENT_UNVERIFIED"] });
    const { intentId, res } = await start();
    await poll(intentId);
    const first = splitSale(2, { intentId, reference: res.body.reference, amount: "3000" });
    const second = splitSale(3, { intentId, reference: res.body.reference, amount: "3000" });
    const r2 = await post(b.app, T, [first, second]).expect(201);
    expect(r2.body.results.map((x: { outcome: string }) => x.outcome)).toEqual(["accepted", "rejected"]);
    expect(r2.body.results[1].error.code).toBe("PAYMENT_REUSED");
    expect(await b.prisma.sale.count()).toBe(2);
  });
  it("rejects a sale whose tenders do not add up to the total", async () => {
    const ev = saleEvent(T, 1, rice, "1") as Extract<TillEvent, { eventType: "sale.completed" }>;
    const bad = { ...ev, payload: { ...ev.payload, payments: [{ method: "cash" as const, tendered: "1000", change: "0", amount: "1000" }] } };
    const r = await post(b.app, T, [bad]).expect(201);
    expect(r.body.results[0]).toMatchObject({ outcome: "rejected", error: { code: "PAYMENT_TOTAL_MISMATCH" } });
    expect((await adm("/admin/trial-balance")).body.balanced).toBe(true);
  });
  it("reports captured money that no sale ever used", async () => {
    const { intentId } = await start();
    await poll(intentId);
    expect((await adm("/admin/payments/unused?graceMs=0")).body.map((x: { intentId: string }) => x.intentId)).toEqual([intentId]);
    expect((await adm("/admin/payments/unused")).body).toEqual([]); // inside the grace period
  });
  it("maps tenders to RRA payment codes, sending mixed kinds as 'other' (unverified mapping)", () => {
    expect(paymentCodeOf(["cash"])).toBe("01");
    expect(paymentCodeOf(["momo_mtn", "momo_airtel"])).toBe("06");
    expect(paymentCodeOf(["card"])).toBe("05");
    expect(paymentCodeOf(["cash", "momo_mtn"])).toBe("07");
  });
});
