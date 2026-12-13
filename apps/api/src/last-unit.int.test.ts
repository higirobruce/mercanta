import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EscPosPrinterSimulator } from "@mercanta/hardware";
import { TillAgent } from "../../pos/src/agent.js";
import { LocalStore } from "../../pos/src/store.js";
import { boot, IDS, resetDb, type Booted } from "./test-helpers.js";
import { DEV_TILL_TOKENS } from "./seed.js";

/**
 * Mandatory test (a): two tills selling the last unit at the same time, online and offline, with reconciliation.
 * Real API over HTTP, two real till agents (SQLite stores), the real Postgres ledger.
 */
let b: Booted & { url?: string };
const admin = { "x-api-key": "dev-admin-key", "content-type": "application/json" };
const api = (path: string, init?: RequestInit) => fetch(`${b.url}${path}`, { ...init, headers: { ...admin, ...(init?.headers ?? {}) } });
const getJson = async (path: string) => (await api(path)).json();
const post = async (path: string, body: unknown) => (await api(path, { method: "POST", body: JSON.stringify(body) })).json();

function till(id: string) {
  const dir = mkdtempSync(join(tmpdir(), "lastunit-"));
  const printer = new EscPosPrinterSimulator();
  const agent = new TillAgent({ tillId: id, deviceToken: DEV_TILL_TOKENS[id]!, apiBase: b.url!, store: new LocalStore(join(dir, "till.sqlite")), printer });
  return agent;
}
const LAST = "LAST-ONE";
const productId = async (sku: string) => (await getJson("/admin/stock/balances")).find((x: { sku: string }) => x.sku === sku).productId as string;
const balance = async (sku: string) => (await getJson("/admin/stock/balances")).find((x: { sku: string }) => x.sku === sku).quantity as string;
const barcodeOf = (agent: TillAgent, sku: string) => agent.o.store.findBySku(sku)!.sku;

beforeAll(async () => { b = await boot(true); });
afterAll(async () => { await b.close(); });
beforeEach(async () => { await resetDb(b.prisma); });

async function ready() {
  const t1 = till(IDS.till1);
  const t2 = till(IDS.till2);
  await Promise.all([t1.syncNow(), t2.syncNow()]);
  await Promise.all([t1.syncNow(), t2.syncNow()]); // second pass: both now know tillCount and stock
  return { t1, t2 };
}
const sellLast = (t: TillAgent) => t.sell({ lines: [{ sku: LAST, quantity: "1" }], tendered: "1000" });

describe("(a) two tills, last unit", () => {
  it("online: exactly one sale succeeds, the other is refused by the store server; stock ends at 0 with no conflicts", async () => {
    const { t1, t2 } = await ready();
    const results = await Promise.allSettled([sellLast(t1), sellLast(t2)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: "INSUFFICIENT_STOCK" });
    await Promise.all([t1.syncNow(), t2.syncNow()]);
    expect((await getJson("/admin/sales")).length).toBe(1);
    expect(await balance(LAST)).toBe("0.000000");
    expect(await b.prisma.syncConflict.count()).toBe(0);
    expect((await getJson("/admin/trial-balance")).balanced).toBe(true);
  });

  it("offline: with one unit left neither till may sell it (share = floor(1/2) = 0); stock is untouched", async () => {
    const { t1, t2 } = await ready();
    t1.networkUp = false; t2.networkUp = false;
    for (const t of [t1, t2]) await expect(sellLast(t)).rejects.toMatchObject({ code: "OFFLINE_STOCK_LIMIT" });
    t1.networkUp = true; t2.networkUp = true;
    await Promise.all([t1.syncNow(), t2.syncNow()]);
    expect((await getJson("/admin/sales")).length).toBe(0);
    expect(await balance(LAST)).toBe("1.000000");
  });

  it("offline with enough stock: each till sells its share, nothing is oversold, and sync reconciles cleanly", async () => {
    await post("/admin/stock/adjustments", { productId: await productId(LAST), quantity: "2", reason: "recount" }); // on hand = 3
    const { t1, t2 } = await ready();
    t1.networkUp = false; t2.networkUp = false;
    await sellLast(t1);
    await sellLast(t2);
    await expect(sellLast(t1)).rejects.toMatchObject({ code: "OFFLINE_STOCK_LIMIT" }); // share exhausted
    t1.networkUp = true; t2.networkUp = true;
    await Promise.all([t1.syncNow(), t2.syncNow()]);
    expect((await getJson("/admin/sales")).length).toBe(2);
    expect(await balance(LAST)).toBe("1.000000");
    expect(await b.prisma.syncConflict.count({ where: { kind: "OVERSOLD" } })).toBe(0);
  });

  it("reconciliation: stock removed centrally while a till is offline -> the offline sale is flagged OVERSOLD, then resolved by a ledgered adjustment", async () => {
    await post("/admin/stock/adjustments", { productId: await productId(LAST), quantity: "1", reason: "recount" }); // on hand = 2 -> share 1 each
    const { t1, t2 } = await ready();
    t1.networkUp = false;
    await post("/admin/stock/adjustments", { productId: await productId(LAST), quantity: "-2", reason: "wastage" }); // on hand = 0, till 1 does not know
    await sellLast(t1); // allowed by its stale estimate
    t1.networkUp = true;
    await t1.syncNow();
    expect(await balance(LAST)).toBe("-1.000000");
    const sale = (await getJson("/admin/sales"))[0];
    expect((await getJson(`/admin/sales/${sale.id}`)).flags).toEqual(["OVERSOLD"]);
    const conflict = (await getJson("/admin/conflicts")).find((c: { kind: string; resolvedAt: string | null }) => c.kind === "OVERSOLD" && !c.resolvedAt);
    const res = await post(`/admin/conflicts/${conflict.id}/resolve`, {});
    expect(res.resolved).toBe(true);
    expect(await balance(LAST)).toBe("0.000000");
    expect((await getJson("/admin/trial-balance")).balanced).toBe(true);
    void t2; void barcodeOf;
  });
});
