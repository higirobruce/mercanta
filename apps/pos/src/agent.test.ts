import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EscPosPrinterSimulator } from "@mercanta/hardware";
import type { CatalogueDelta, EventBatchResult, TillEvent } from "@mercanta/contracts";
import { SaleBlockedError, TillAgent } from "./agent.js";
import { LocalStore } from "./store.js";

const TILL = "01900000-0000-7000-8000-0000000000a1";
const catalogue: CatalogueDelta = {
  cursor: "c1", serverTime: "2026-12-13T10:00:00.000Z",
  products: [
    { productId: "01900000-0000-7000-8000-000000000101", sku: "RICE", name: "Rice 5kg", unit: "pc", taxCode: "A", taxRate: "0.00", unitPrice: "6500.0000", barcodes: ["2990000000011"] },
    { productId: "01900000-0000-7000-8000-000000000102", sku: "SODA", name: "Soda", unit: "pc", taxCode: "B", taxRate: "18.00", unitPrice: "600.0000", barcodes: ["2990000000028"] },
  ],
};

/** In-memory fake of the API: dedups by idempotency key, tracks a contiguous cursor, can drop responses. */
class FakeApi {
  accepted = new Map<string, TillEvent>();
  acked = 0;
  dropResponses = 0; // number of upcoming events responses to lose after processing
  down = false;
  calls: string[] = [];
  fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    this.calls.push(url);
    if (this.down) throw new Error("ECONNREFUSED");
    if (url.includes("/catalogue")) return new Response(JSON.stringify(catalogue), { status: 200 });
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
    await agent.sell({ lines: [{ barcode: "2990000000011", quantity: "1" }], tendered: "7000" });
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
    api.down = false;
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
