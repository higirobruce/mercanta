import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { uuidv7, idempotencyKey } from "@mercanta/domain";
import { verifyBundle, verifyPin } from "@mercanta/auth";
import type { TillEvent } from "@mercanta/contracts";
import { admin, bearer, boot, catalogue, IDS, post, refundEvent, resetDb, saleEvent, type Booted, type CatItem } from "./test-helpers.js";
import { DEMO_CASHIERS } from "./seed.js";

let b: Booted;
let rice: CatItem;
const get = (p: string) => request(b.app.getHttpServer()).get(`/api/v1${p}`).set(admin).expect(200);
const bundle = async () => (await request(b.app.getHttpServer()).get(`/api/v1/sync/terminals/${IDS.till1}/credentials`).set(bearer(IDS.till1)).expect(200)).body;

beforeAll(async () => { b = await boot(); });
afterAll(async () => { await b.close(); });
beforeEach(async () => { await resetDb(b.prisma); rice = (await catalogue(b.app)).find((c) => c.sku === "RICE-5KG")!; });

const open = (seq: number, sessionId: string, float = "20000"): TillEvent => ({ eventType: "session.opened", eventId: uuidv7(), idempotencyKey: idempotencyKey(IDS.till1, seq), seq, occurredAt: new Date().toISOString(), payload: { sessionId, tillId: IDS.till1, cashierId: IDS.alice, openingFloat: float } });
const close = (seq: number, sessionId: string, counted: string, claimed: string): TillEvent => ({ eventType: "session.closed", eventId: uuidv7(), idempotencyKey: idempotencyKey(IDS.till1, seq), seq, occurredAt: new Date().toISOString(), payload: { sessionId, tillId: IDS.till1, cashierId: IDS.alice, counted, expectedClaimed: claimed } });
const move = (seq: number, sessionId: string, direction: "in" | "out", amount: string): TillEvent => ({ eventType: "session.cash_moved", eventId: uuidv7(), idempotencyKey: idempotencyKey(IDS.till1, seq), seq, occurredAt: new Date().toISOString(), payload: { movementId: uuidv7(), sessionId, tillId: IDS.till1, cashierId: IDS.alice, direction, amount, reason: "test" } });
const inSession = (e: TillEvent, sessionId: string): TillEvent => ({ ...e, payload: { ...e.payload, sessionId, cashierId: IDS.alice } } as TillEvent);

describe("credential bundle (ADR 004)", () => {
  it("is signed, carries hashed PINs that verify, and changes version on revocation", async () => {
    const s = await bundle();
    expect(verifyBundle(s, s.publicKey)).toBe(true);
    expect(s.bundle.cashiers).toHaveLength(3);
    const alice = s.bundle.cashiers.find((c: { id: string }) => c.id === IDS.alice);
    expect(verifyPin("1111", alice.pin)).toBe(true);
    expect(verifyPin("1112", alice.pin)).toBe(false);
    expect(JSON.stringify(s)).not.toContain("1111");
    await request(b.app.getHttpServer()).post(`/api/v1/admin/cashiers/${IDS.alice}/revoke`).set(admin).expect(201);
    const s2 = await bundle();
    expect(s2.version).not.toBe(s.version);
    expect(s2.bundle.cashiers.find((c: { id: string }) => c.id === IDS.alice).active).toBe(false);
    expect(s2.publicKey).toBe(s.publicKey); // stable key: tills can pin it
  });
  it("creates a cashier through the admin API and rejects a bad PIN", async () => {
    await request(b.app.getHttpServer()).post("/api/v1/admin/cashiers").set(admin).send({ name: "Bob", role: "cashier", pin: "12" }).expect(400);
    await request(b.app.getHttpServer()).post("/api/v1/admin/cashiers").set(admin).send({ name: "Bob", role: "cashier", pin: "4444" }).expect(201);
    expect((await bundle()).bundle.cashiers).toHaveLength(4);
  });
});

describe("till sessions", () => {
  it("recomputes expected cash on the server, posts the variance to the ledger, and stays balanced", async () => {
    const sid = uuidv7();
    const sale = inSession(saleEvent(IDS.till1, 2, rice, "2"), sid); // cash +13000
    const refund = inSession(refundEvent(IDS.till1, 3, sale as never, [{ lineNo: 1, quantity: "1" }]), sid); // cash -6500
    // float 20000 + 13000 - 6500 + 1000 in - 500 out = 27000 expected; the cashier counted 26900 (short 100)
    const res = await post(b.app, IDS.till1, [open(1, sid), sale, refund, move(4, sid, "in", "1000"), move(5, sid, "out", "500"), close(6, sid, "26900", "27000")]).expect(201);
    expect(res.body.results.map((r: { outcome: string }) => r.outcome)).toEqual(Array(6).fill("accepted"));
    const row = (await get("/admin/sessions")).body[0];
    expect(row).toMatchObject({ openingFloat: "20000.0000", expected: "27000.0000", counted: "26900.0000", variance: "-100.0000" });
    const tb = (await get("/admin/trial-balance")).body;
    expect(tb.balanced).toBe(true);
    expect(tb.rows.find((r: { code: string }) => r.code === "5200").balance).toBe("100.0000"); // short = expense (debit)
    // cash account: sales 13000 - refund 6500 - 100 short
    expect(tb.rows.find((r: { code: string }) => r.code === "1010").balance).toBe((13000 - 6500 - 100).toFixed(4));
  });
  it("posts nothing for an exact count, flags a wrong claim, and treats a repeated close as a duplicate", async () => {
    const sid = uuidv7();
    const closeEv = close(2, sid, "20000", "19999");
    const r = await post(b.app, IDS.till1, [open(1, sid), closeEv]).expect(201);
    expect(r.body.results[1].flags).toEqual(["EXPECTED_MISMATCH"]);
    expect(await b.prisma.journalEntry.count({ where: { postingType: "till_variance" } })).toBe(0);
    const again = await post(b.app, IDS.till1, [closeEv]).expect(201);
    expect(again.body.results[0].outcome).toBe("duplicate");
  });
  it("over count posts Dr Cash / Cr Over-short", async () => {
    const sid = uuidv7();
    await post(b.app, IDS.till1, [open(1, sid, "1000"), close(2, sid, "1250", "1000")]).expect(201);
    const tb = (await get("/admin/trial-balance")).body;
    expect(tb.rows.find((r: { code: string }) => r.code === "5200").balance).toBe("-250.0000");
    expect(tb.balanced).toBe(true);
  });
  it("rejects closing a session the server never saw, dead-lettering it", async () => {
    const r = await post(b.app, IDS.till1, [close(1, uuidv7(), "0", "0")]).expect(201);
    expect(r.body.results[0]).toMatchObject({ outcome: "rejected", error: { code: "SESSION_NOT_FOUND" } });
  });
});

describe("revoked credentials", () => {
  it("flags a sale made after the cashier was revoked, but not one made before", async () => {
    const before = saleEvent(IDS.till1, 1, rice, "1");
    (before as { occurredAt: string }).occurredAt = new Date(Date.now() - 60_000).toISOString();
    (before.payload as { cashierId: string }).cashierId = IDS.alice;
    const after = saleEvent(IDS.till1, 2, rice, "1");
    (after as { occurredAt: string }).occurredAt = new Date(Date.now() + 60_000).toISOString();
    (after.payload as { cashierId: string }).cashierId = IDS.alice;
    await request(b.app.getHttpServer()).post(`/api/v1/admin/cashiers/${IDS.alice}/revoke`).set(admin).expect(201);
    const r = await post(b.app, IDS.till1, [before, after]).expect(201);
    expect(r.body.results[0].flags ?? []).not.toContain("REVOKED_CREDENTIAL");
    expect(r.body.results[1].outcome).toBe("accepted"); // goods were sold: never rejected
    expect(r.body.results[1].flags).toContain("REVOKED_CREDENTIAL");
    expect((await get("/admin/conflicts")).body.filter((c: { kind: string }) => c.kind === "REVOKED_CREDENTIAL")).toHaveLength(1);
  });
  it("demo cashiers exist", () => { expect(DEMO_CASHIERS).toHaveLength(3); });
});
