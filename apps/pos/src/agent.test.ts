import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EscPosPrinterSimulator } from "@mercanta/hardware";
import { generateSigningKey, hashPin, signBundle, type BundleCashier } from "@mercanta/auth";
import type { CatalogueDelta, EventBatchResult, TillEvent } from "@mercanta/contracts";
import { PaymentNotCapturedError, PaymentOfflineError, SaleBlockedError, StockRefusedError, TillAgent } from "./agent.js";
import { LocalStore } from "./store.js";

const TILL = "01900000-0000-7000-8000-0000000000a1";
const catalogue: CatalogueDelta = {
  cursor: "c1", serverTime: "2026-12-13T10:00:00.000Z",
  products: [
    { productId: "01900000-0000-7000-8000-000000000101", sku: "RICE", name: "Rice 5kg", unit: "pc", taxCode: "A", taxRate: "0.00", unitPrice: "6500.0000", isStocked: true, barcodes: ["2990000000011"] },
    { productId: "01900000-0000-7000-8000-000000000102", sku: "SODA", name: "Soda", unit: "pc", taxCode: "B", taxRate: "18.00", unitPrice: "600.0000", isStocked: true, barcodes: ["2990000000028"] },
  ],
};

/** In-memory fake of the API: dedups by idempotency key, tracks a contiguous cursor, can drop responses. */
class FakeApi {
  accepted = new Map<string, TillEvent>();
  acked = 0;
  dropResponses = 0; // number of upcoming events responses to lose after processing
  down = false;
  calls: string[] = [];
  onHand = "1000";
  tillCount = 1;
  reserveStatus = 201;
  reserveItems: unknown[] = [];
  now: () => number = Date.now;
  /** Fiscal provider simulation: while rraUp the provider's confirmed RRA contact is "now"; otherwise it stays at the last value. */
  rraUp = true;
  lastRra: number | null = null;
  fiscalDocs: Array<Record<string, unknown>> = [];
  key = generateSigningKey();
  cashiers: BundleCashier[] = [
    { id: "c-alice", name: "Alice", role: "cashier", active: true, pin: hashPin("1111") },
    { id: "c-sam", name: "Sam", role: "supervisor", active: true, pin: hashPin("2222") },
    { id: "c-mary", name: "Mary", role: "manager", active: true, pin: hashPin("3333") },
  ];
  intents = new Map<string, { intentId: string; method: string; amount: string; status: string; reference: string | null; reason: string | null }>();
  fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    this.calls.push(url);
    if (this.down) throw new Error("ECONNREFUSED");
    const pm = /\/payments(?:\/([^/]+))?(\/cancel)?$/.exec(url);
    if (pm) {
      if (init?.method === "POST" && !pm[1]) {
        const b = JSON.parse(String(init.body)) as { intentId: string; method: string; amount: string };
        const v = { intentId: b.intentId, method: b.method, amount: b.amount, status: "pending", reference: null, reason: null };
        this.intents.set(b.intentId, v);
        return new Response(JSON.stringify(v), { status: 201 });
      }
      const v = this.intents.get(pm[1]!)!;
      if (pm[2]) v.status = "cancelled";
      return new Response(JSON.stringify(v), { status: 200 });
    }
    if (url.includes("/credentials")) {
      const t = this.now();
      return new Response(JSON.stringify(signBundle({ tillId: TILL, issuedAt: new Date(t).toISOString(), validUntil: new Date(t + 72 * 3_600_000).toISOString(), cashiers: this.cashiers }, this.key.privateKeyPem)), { status: 200 });
    }
    if (url.includes("/fiscal")) {
      if (this.rraUp) this.lastRra = this.now();
      const after = Number(new URL(url).searchParams.get("after") ?? 0);
      return new Response(JSON.stringify({ serverTime: "x", provider: { reachable: this.rraUp, lastRraContactAt: this.lastRra ? new Date(this.lastRra).toISOString() : null }, documents: this.fiscalDocs.filter((d) => (d.cursor as number) > after) }), { status: 200 });
    }
    if (url.includes("/catalogue")) return new Response(JSON.stringify(catalogue), { status: 200 });
    if (url.includes("/stock")) return new Response(JSON.stringify({ serverTime: "x", tillCount: this.tillCount, items: catalogue.products.map((p) => ({ productId: p.productId, onHand: this.onHand })) }), { status: 200 });
    if (url.includes("/reservations")) return new Response(JSON.stringify({ items: this.reserveItems }), { status: this.reserveStatus });
    const body = JSON.parse(String(init?.body)) as { events: TillEvent[] };
    const results = body.events.map((e) => {
      const dup = this.accepted.has(e.idempotencyKey);
      this.accepted.set(e.idempotencyKey, e);
      return { idempotencyKey: e.idempotencyKey, outcome: dup ? "duplicate" : "accepted" } as const;
    });
    while ([...this.accepted.values()].some((e) => e.seq === this.acked + 1)) this.acked += 1;
    const out: EventBatchResult = { results: [...results], ackedThroughSeq: this.acked };
    if (this.dropResponses > 0) { this.dropResponses -= 1; throw new Error("connection reset after processing"); }
    return new Response(JSON.stringify(out), { status: 201 });
  };
}

const dirs: string[] = [];
function mk(api: FakeApi, path?: string, extra: Partial<ConstructorParameters<typeof TillAgent>[0]> = {}) {
  const p = path ?? join(mkdtempSync(join(tmpdir(), "till-")), "till.sqlite");
  dirs.push(p);
  const store = new LocalStore(p);
  const printer = new EscPosPrinterSimulator();
  let t = Date.parse("2026-12-13T10:00:00Z");
  const clock = { now: () => t, advance: (ms: number) => { t += ms; } };
  api.now = clock.now;
  const agent = new TillAgent({ tillId: TILL, deviceToken: "x", apiBase: "http://api/api/v1", store, printer, fetchFn: api.fetch, now: clock.now, ...extra });
  return { agent, store, printer, clock, path: p };
}
const H = 3_600_000;
afterEach(() => { dirs.length = 0; });

describe("till agent", () => {
  it("cannot sell before the first sync (cold till) and sells scanned items offline afterwards", async () => {
    const api = new FakeApi();
    const { agent, printer } = mk(api);
    await expect(agent.sell({ lines: [{ barcode: "2990000000011", quantity: "1" }], tendered: "10000" })).rejects.toBeInstanceOf(SaleBlockedError);
    await agent.syncNow();
    expect(agent.state().catalogueSize).toBe(2);
    api.down = true;
    const r = await agent.sell({ lines: [{ barcode: "2990000000011", quantity: "1" }, { barcode: "2990000000028", quantity: "2" }], tendered: "10000" });
    expect(r.total).toBe("7700.0000");
    expect(r.change).toBe("2300.0000");
    expect(r.printed).toBe(true);
    expect(printer.jobs[0]!.lines.join("\n")).toContain("NOT A FISCAL RECEIPT");
    expect(printer.drawerKicks).toBe(1);
    expect(agent.state().pending).toBe(1);
  });

  it("(b) a lost acknowledgement causes a resend that the server answers as duplicate; nothing is lost or doubled", async () => {
    const api = new FakeApi();
    const { agent } = mk(api);
    await agent.syncNow();
    api.down = true;
    await agent.sell({ lines: [{ barcode: "2990000000011", quantity: "1" }], tendered: "7000" });
    await agent.syncNow(); // settle background syncs while down
    api.down = false;
    api.dropResponses = 1; // server processes the batch, the till never hears back
    await agent.syncNow();
    expect(agent.state().pending).toBe(1); // still pending locally
    expect(api.accepted.size).toBe(1);
    await agent.syncNow(); // resend
    expect(agent.state().pending).toBe(0);
    expect(api.accepted.size).toBe(1);
    expect(agent.state().ackedThroughSeq).toBe(1);
  });

  it("survives a terminal restart with unsynchronised sales and then syncs them", async () => {
    const api = new FakeApi();
    const a = mk(api);
    await a.agent.syncNow();
    api.down = true;
    for (let i = 0; i < 3; i++) await a.agent.sell({ lines: [{ barcode: "2990000000028", quantity: "1" }], tendered: "1000" });
    a.store.close(); // "power cut"
    const b = mk(api, a.path);
    expect(b.agent.state().pending).toBe(3);
    expect(b.store.getEvent(3)).not.toBeNull();
    api.down = false;
    await b.agent.syncNow();
    expect(b.agent.state().pending).toBe(0);
    expect([...api.accepted.values()].map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it("sync interrupted mid-way resumes from the server's cursor", async () => {
    const api = new FakeApi();
    const { agent } = mk(api, undefined, { batchSize: 2 });
    await agent.syncNow();
    api.down = true;
    for (let i = 0; i < 5; i++) await agent.sell({ lines: [{ barcode: "2990000000028", quantity: "1" }], tendered: "1000" });
    await agent.syncNow(); // let any background sync started by sell() settle while the server is still down
    api.down = false;
    api.dropResponses = 2; // the next two batch responses are lost after the server processed them
    let failures = 0;
    for (let i = 0; i < 8 && agent.state().pending > 0; i++) {
      await agent.syncNow();
      if (agent.state().lastError) failures += 1;
    }
    expect(failures).toBe(2);
    expect(agent.state().pending).toBe(0);
    expect(api.accepted.size).toBe(5);
    expect(agent.state().ackedThroughSeq).toBe(5);
  });

  it("blocks normal sales when the fiscal window (24 h) expires, and resumes after a sync; warns first", async () => {
    const api = new FakeApi();
    const { agent, clock } = mk(api);
    await agent.syncNow();
    api.down = true;
    clock.advance(21 * H);
    expect(agent.state().fiscalWindow.state).toBe("warn");
    await agent.sell({ lines: [{ barcode: "2990000000011", quantity: "1" }], tendered: "7000" }); // still allowed
    clock.advance(4 * H);
    expect(agent.state().fiscalWindow.state).toBe("expired");
    await expect(agent.sell({ lines: [{ barcode: "2990000000011", quantity: "1" }], tendered: "7000" })).rejects.toMatchObject({ reason: "FISCAL_WINDOW_EXPIRED" });
    api.down = false;
    await agent.syncNow();
    await agent.sell({ lines: [{ barcode: "2990000000011", quantity: "1" }], tendered: "7000" });
  });

  it("the fiscal window follows the provider's last RRA contact, not the till's sync: sync can work while fiscal sales stop", async () => {
    const api = new FakeApi();
    const { agent, clock } = mk(api);
    await agent.syncNow();
    api.rraUp = false; // store server reachable, but the VSDC has lost its RRA link
    clock.advance(21 * H);
    await agent.syncNow();
    expect(agent.state().lastSyncAt).not.toBeNull();
    expect(agent.state().operationalWindow.state).toBe("ok");
    expect(agent.state().fiscalWindow.state).toBe("warn");
    clock.advance(4 * H);
    await agent.syncNow(); // sync succeeds, fiscal confirmation does not move
    expect(agent.state().fiscalWindow.state).toBe("expired");
    await expect(agent.sell({ lines: [{ barcode: "2990000000011", quantity: "1" }], tendered: "7000" })).rejects.toMatchObject({ reason: "FISCAL_WINDOW_EXPIRED" });
    api.rraUp = true;
    await agent.syncNow();
    await agent.sell({ lines: [{ barcode: "2990000000011", quantity: "1" }], tendered: "7000" });
  });

  it("prints a provisional ticket at the sale and a fiscal receipt only once the provider's response has arrived", async () => {
    const api = new FakeApi();
    const { agent, printer } = mk(api);
    await agent.syncNow();
    const r = await agent.sell({ lines: [{ barcode: "2990000000011", quantity: "1" }], tendered: "7000" });
    await agent.syncNow();
    expect(printer.jobs[0]!.lines.join("\n")).toContain("NOT A FISCAL RECEIPT");
    expect(agent.recentSales()[0]).toMatchObject({ fiscal: "pending", fiscalReceiptNo: null });
    await agent.reprint(r.seq);
    expect(printer.jobs[1]!.lines.join("\n")).toContain("NOT A FISCAL RECEIPT"); // nothing acknowledged yet
    api.fiscalDocs.push({ cursor: 7, terminalSeq: r.seq, sourceType: "sale", kind: "NS", fiscalReceiptNo: 41, receiptCounter: "9/41 NS", sdcId: "SDC1", sdcDateTime: "2026-12-13T10:00:01.000Z", internalData: "ABCDEFGH12345678", signature: "1111222233334444", qrPayload: "q#r" });
    await agent.syncNow();
    expect(agent.recentSales()[0]).toMatchObject({ fiscal: "acknowledged", fiscalReceiptNo: 41 });
    await agent.reprint(r.seq);
    const text = printer.jobs[2]!.lines.join("\n");
    expect(text).toContain("FISCAL RECEIPT (NS)");
    expect(text).toContain("Signature: 1111 2222 3333 4444");
    expect(text).not.toContain("NOT A FISCAL RECEIPT");
    await agent.syncNow(); // cursor is persisted: the same document is not re-fetched
    expect(api.calls.filter((c) => c.includes("/fiscal")).at(-1)).toContain("after=7");
  });

  it("a printer failure never loses the sale; it can be reprinted", async () => {
    const api = new FakeApi();
    const { agent, printer } = mk(api);
    await agent.syncNow();
    printer.failNext = true;
    const r = await agent.sell({ lines: [{ barcode: "2990000000011", quantity: "1" }], tendered: "7000" });
    expect(r.printed).toBe(false);
    expect(agent.recentSales()).toHaveLength(1);
    await agent.reprint(1);
    expect(printer.jobs).toHaveLength(1);
  });

  it("rejects unknown barcodes and short tender without committing anything", async () => {
    const api = new FakeApi();
    const { agent, store } = mk(api);
    await agent.syncNow();
    await expect(agent.sell({ lines: [{ barcode: "0000000000000", quantity: "1" }], tendered: "1" })).rejects.toThrow(/Unknown barcode/);
    await expect(agent.sell({ lines: [{ barcode: "2990000000011", quantity: "1" }], tendered: "100" })).rejects.toThrow(/less than total/);
    expect(store.listEvents()).toHaveLength(0);
  });

  it("sale events are append-only in the local store", async () => {
    const api = new FakeApi();
    const { agent, store } = mk(api);
    await agent.syncNow();
    await agent.sell({ lines: [{ barcode: "2990000000011", quantity: "1" }], tendered: "7000" });
    expect(() => store.db.exec("UPDATE sale_event SET payload='{}'")).toThrow(/append-only/);
    expect(() => store.db.exec("DELETE FROM sale_event")).toThrow(/append-only/);
  });
});

describe("stock rules (ADR 012)", () => {
  const rice = "2990000000011";
  it("online: a refusal from the store server stops the sale and nothing is committed", async () => {
    const api = new FakeApi();
    const { agent, store } = mk(api);
    await agent.syncNow();
    api.reserveStatus = 409;
    api.reserveItems = [{ productId: catalogue.products[0]!.productId, available: "0.000000", requested: "1.000000" }];
    await expect(agent.sell({ lines: [{ barcode: rice, quantity: "1" }], tendered: "7000" })).rejects.toMatchObject({ code: "INSUFFICIENT_STOCK", items: [{ sku: "RICE", available: "0.000000" }] });
    expect(store.listEvents()).toHaveLength(0);
  });

  it("offline: each till may sell only floor(on-hand / tills) since the last sync, so two tills cannot both take the last unit", async () => {
    const api = new FakeApi();
    api.onHand = "1"; api.tillCount = 2;
    const { agent } = mk(api);
    await agent.syncNow();
    api.down = true;
    await expect(agent.sell({ lines: [{ barcode: rice, quantity: "1" }], tendered: "7000" })).rejects.toBeInstanceOf(StockRefusedError); // share = floor(1/2) = 0
    api.onHand = "5"; api.down = false;
    await agent.syncNow(); // refresh estimate: share = floor(5/2) = 2
    api.down = true;
    await agent.sell({ lines: [{ barcode: rice, quantity: "1" }], tendered: "7000" });
    await agent.sell({ lines: [{ barcode: rice, quantity: "1" }], tendered: "7000" });
    await expect(agent.sell({ lines: [{ barcode: rice, quantity: "1" }], tendered: "7000" })).rejects.toMatchObject({ code: "OFFLINE_STOCK_LIMIT" });
  });

  it("offline with unknown stock (never pulled) is refused rather than guessed", async () => {
    const api = new FakeApi();
    const { agent, store } = mk(api);
    await agent.syncNow();
    store.db.exec("DELETE FROM stock_estimate");
    api.down = true;
    await expect(agent.sell({ lines: [{ barcode: rice, quantity: "1" }], tendered: "7000" })).rejects.toMatchObject({ code: "OFFLINE_STOCK_LIMIT" });
  });
});

describe("refunds on the till", () => {
  const rice = "2990000000011";
  it("partial then remaining refund, never more than sold; works offline; prints a refund receipt referencing the original", async () => {
    const api = new FakeApi();
    const { agent, printer } = mk(api);
    await agent.syncNow();
    const sold = await agent.sell({ lines: [{ barcode: rice, quantity: "3" }], tendered: "20000" });
    api.down = true;
    const r1 = await agent.refund({ seq: sold.seq, lines: [{ lineNo: 1, quantity: "1" }] });
    expect(r1.total).toBe("6500.0000");
    const text = printer.jobs.at(-1)!.lines.join("\n");
    expect(text).toContain(`REFUND of receipt ${sold.receiptNo}`);
    expect(text).toContain("REFUND TOTAL RWF");
    await expect(agent.refund({ seq: sold.seq, lines: [{ lineNo: 1, quantity: "3" }] })).rejects.toThrow(/exceeds remaining/);
    const r2 = await agent.refund({ seq: sold.seq, lines: [{ lineNo: 1, quantity: "2" }] });
    expect(r2.total).toBe("13000.0000");
    await expect(agent.refund({ seq: sold.seq, lines: [{ lineNo: 1, quantity: "1" }] })).rejects.toThrow(/exceeds remaining/);
    expect(agent.refundable(sold.seq).lines[0]!.remaining).toBe("0.000000");
    api.down = false;
    await agent.syncNow();
    expect([...api.accepted.values()].map((e) => e.eventType)).toEqual(["sale.completed", "sale.refunded", "sale.refunded"]);
  });
  it("cannot refund a sale this till does not have", async () => {
    const api = new FakeApi();
    const { agent } = mk(api);
    await agent.syncNow();
    await expect(agent.refund({ seq: 99, lines: [{ lineNo: 1, quantity: "1" }] })).rejects.toThrow(/No sale/);
  });
});

describe("cashier login, sessions and approvals (ADR 004)", () => {
  const RICE = "2990000000011";
  const sellRice = (agent: TillAgent) => agent.sell({ lines: [{ barcode: RICE, quantity: "1" }], tendered: "7000" });

  it("cannot log in before the first sync; then logs in offline with the right PIN only", async () => {
    const api = new FakeApi();
    const { agent } = mk(api, undefined, { requireLogin: true });
    expect(() => agent.login("c-alice", "1111")).toThrowError(expect.objectContaining({ code: "NO_CREDENTIALS" }));
    await agent.syncNow();
    api.down = true;
    expect(agent.cashiers().map((c) => c.name)).toEqual(["Alice", "Sam", "Mary"]);
    expect(JSON.stringify(agent.cashiers())).not.toContain("hash");
    expect(() => agent.login("c-alice", "9999")).toThrowError(expect.objectContaining({ code: "BAD_PIN", extra: { attemptsLeft: 4 } }));
    expect(agent.login("c-alice", "1111")).toMatchObject({ id: "c-alice", role: "cashier" });
  });

  it("locks a user for 15 minutes after 5 wrong PINs, and the lock survives a restart", async () => {
    const api = new FakeApi();
    const a = mk(api, undefined, { requireLogin: true });
    await a.agent.syncNow();
    for (let i = 0; i < 4; i++) expect(() => a.agent.login("c-alice", "0000")).toThrowError(expect.objectContaining({ code: "BAD_PIN" }));
    expect(() => a.agent.login("c-alice", "0000")).toThrowError(expect.objectContaining({ code: "LOCKED" }));
    expect(() => a.agent.login("c-alice", "1111")).toThrowError(expect.objectContaining({ code: "LOCKED" })); // even the right PIN
    a.store.close();
    const b = mk(api, a.path, { requireLogin: true, now: a.clock.now });
    expect(() => b.agent.login("c-alice", "1111")).toThrowError(expect.objectContaining({ code: "LOCKED" }));
    a.clock.advance(16 * 60_000);
    expect(b.agent.login("c-alice", "1111").id).toBe("c-alice");
    expect(b.agent.login("c-sam", "2222").id).toBe("c-sam"); // other users were never locked
  });

  it("refuses logins once the bundle is older than its validity, and a revoked user after the next sync", async () => {
    const api = new FakeApi();
    const { agent, clock } = mk(api, undefined, { requireLogin: true });
    await agent.syncNow();
    api.down = true;
    clock.advance(73 * H);
    expect(() => agent.login("c-alice", "1111")).toThrowError(expect.objectContaining({ code: "CREDENTIALS_STALE" }));
    api.down = false;
    api.cashiers = api.cashiers.map((c) => (c.id === "c-alice" ? { ...c, active: false } : c));
    expect(agent.login.bind(agent, "c-alice", "1111")).toThrow(); // still stale until a sync
    await agent.syncNow();
    expect(() => agent.login("c-alice", "1111")).toThrowError(expect.objectContaining({ code: "INACTIVE" }));
    expect(agent.cashiers().map((c) => c.id)).not.toContain("c-alice");
  });

  it("rejects a bundle signed by a different key than the one pinned on first contact", async () => {
    const api = new FakeApi();
    const { agent } = mk(api, undefined, { requireLogin: true });
    await agent.syncNow();
    api.key = generateSigningKey();
    await agent.syncNow();
    expect(agent.state().lastError).toContain("pinned key");
  });

  it("requires login and an open session to sell; sale carries cashier, session and bundle version", async () => {
    const api = new FakeApi();
    const { agent, store } = mk(api, undefined, { requireLogin: true });
    await agent.syncNow();
    await expect(sellRice(agent)).rejects.toMatchObject({ code: "LOGIN_REQUIRED" });
    agent.login("c-alice", "1111");
    await expect(sellRice(agent)).rejects.toMatchObject({ code: "SESSION_REQUIRED" });
    const sess = agent.openSession("20000");
    await sellRice(agent);
    const p = JSON.parse(store.getEvent(2)!.payload);
    expect(p).toMatchObject({ cashierId: "c-alice", sessionId: sess.sessionId });
    expect(p.bundleVersion).toHaveLength(12);
  });

  it("closes a session with expected cash from its own events and reports the variance; closing logs out", async () => {
    const api = new FakeApi();
    const { agent } = mk(api, undefined, { requireLogin: true });
    await agent.syncNow();
    agent.login("c-alice", "1111");
    agent.openSession("20000");
    await sellRice(agent); // +6500
    expect(() => agent.cashMove("out", "500", "supplies")).toThrowError(expect.objectContaining({ code: "APPROVAL_REQUIRED" }));
    expect(() => agent.cashMove("out", "500", "supplies", { id: "c-alice", pin: "1111" })).toThrowError(expect.objectContaining({ code: "NOT_ALLOWED" }));
    agent.cashMove("out", "500", "supplies", { id: "c-sam", pin: "2222" });
    agent.cashMove("in", "100", "change top-up");
    expect(agent.expectedCash()).toBe("26100.0000");
    const r = agent.closeSession("26000");
    expect(r).toEqual({ expected: "26100.0000", counted: "26000.0000", variance: "-100.0000" });
    expect(agent.currentSession()).toBeNull();
    expect(agent.loggedIn).toBeNull();
    await agent.syncNow();
    expect([...api.accepted.values()].map((e) => e.eventType)).toEqual(["session.opened", "sale.completed", "session.cash_moved", "session.cash_moved", "session.closed"]);
    expect(agent.recentSales()).toHaveLength(1); // session events are not receipts
  });

  it("a refund needs a supervisor or manager PIN; a cashier cannot approve their own refund", async () => {
    const api = new FakeApi();
    const { agent, store } = mk(api, undefined, { requireLogin: true });
    await agent.syncNow();
    agent.login("c-alice", "1111");
    agent.openSession("0");
    const sale = await sellRice(agent);
    await expect(agent.refund({ seq: sale.seq, lines: [{ lineNo: 1, quantity: "1" }] })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    await expect(agent.refund({ seq: sale.seq, lines: [{ lineNo: 1, quantity: "1" }], approver: { id: "c-alice", pin: "1111" } })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await expect(agent.refund({ seq: sale.seq, lines: [{ lineNo: 1, quantity: "1" }], approver: { id: "c-sam", pin: "0000" } })).rejects.toMatchObject({ code: "BAD_PIN" });
    expect(store.eventsOfType("sale.refunded")).toHaveLength(0); // nothing committed by the failed attempts
    const r = await agent.refund({ seq: sale.seq, lines: [{ lineNo: 1, quantity: "1" }], approver: { id: "c-mary", pin: "3333" } });
    expect(JSON.parse(store.getEvent(r.seq)!.payload)).toMatchObject({ approvedBy: "c-mary", cashierId: "c-alice" });
  });
});

describe("non-cash tenders (ADR 015)", () => {
  const rice = "2990000000011";
  async function ready() {
    const api = new FakeApi();
    const t = mk(api, undefined, { requireLogin: true });
    await t.agent.syncNow();
    t.agent.login("c-alice", "1111");
    t.agent.openSession("10000");
    return { api, ...t };
  }

  it("split sale: captured MoMo plus cash; expected cash counts only the cash; receipt lists each tender", async () => {
    const { api, agent, printer } = await ready();
    const i = await agent.startPayment({ method: "momo_mtn", amount: "4000", msisdn: "250788123456" });
    api.intents.get(i.intentId)!.status = "captured"; api.intents.get(i.intentId)!.reference = "MTN-1";
    const r = await agent.sell({ lines: [{ barcode: rice, quantity: "1" }], intentIds: [i.intentId], tendered: "3000" });
    expect(r.total).toBe("6500.0000");
    expect(Number(r.change)).toBe(500); // cash tendered 3000 against 2500 owed
    const text = printer.jobs[0]!.lines.join("\n");
    expect(text).toContain("MTN MoMo");
    expect(Number(agent.expectedCash())).toBe(12500); // 10000 float + 2500 cash share; MoMo never enters the drawer
  });

  it("offline: mobile money is refused with a clear message and nothing is committed", async () => {
    const { api, agent, store } = await ready();
    api.down = true;
    await expect(agent.startPayment({ method: "card", amount: "1000" })).rejects.toBeInstanceOf(PaymentOfflineError);
    expect(store.listEvents().filter((e) => e.eventType === "sale.completed")).toHaveLength(0);
  });

  it("a payment that is not captured never completes the sale", async () => {
    const { api, agent, store } = await ready();
    const i = await agent.startPayment({ method: "momo_mtn", amount: "6500", msisdn: "250788123456" });
    api.intents.get(i.intentId)!.status = "pending_reconcile";
    await expect(agent.sell({ lines: [{ barcode: rice, quantity: "1" }], intentIds: [i.intentId] })).rejects.toBeInstanceOf(PaymentNotCapturedError);
    expect(store.listEvents().filter((e) => e.eventType === "sale.completed")).toHaveLength(0);
  });
});
