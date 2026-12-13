import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { MockVsdc } from "@mercanta/fiscal";
import { admin, bearer, boot, catalogue, IDS, post, refundEvent, resetDb, saleEvent, type Booted, type CatItem } from "./test-helpers.js";
import { FISCAL_PROVIDER, FiscalService } from "./fiscal/fiscal.service.js";

let b: Booted;
let vsdc: MockVsdc;
let fiscal: FiscalService;
let rice: CatItem;
const get = (p: string) => request(b.app.getHttpServer()).get(`/api/v1${p}`).set(admin).expect(200);

beforeAll(async () => { b = await boot(); vsdc = b.app.get(FISCAL_PROVIDER); fiscal = b.app.get(FiscalService); });
afterAll(async () => { await b.close(); });
beforeEach(async () => {
  await resetDb(b.prisma);
  vsdc.localDown = false; vsdc.rraLinkUp = true;
  rice = (await catalogue(b.app)).find((c) => c.sku === "RICE-5KG")!;
});

describe("fiscalization", () => {
  it("fiscalizes an accepted sale once, with provider data, and a re-run adds nothing", async () => {
    const sale = saleEvent(IDS.till1, 1, rice, "1");
    await post(b.app, IDS.till1, [sale]).expect(201);
    expect(await b.prisma.fiscalDocument.count()).toBe(1); // fiscalized inside the sync call
    expect((await fiscal.fiscalizePending()).issued).toBe(0);
    expect(await b.prisma.fiscalDocument.count()).toBe(1);
    const saleId = (sale.payload as { saleId: string }).saleId;
    const detail = (await get(`/admin/sales/${saleId}`)).body;
    expect(detail.fiscalStatus).toBe("acknowledged");
    expect(detail.fiscal.receiptCounter).toMatch(/^\d+\/\d+ NS$/);
    expect(detail.fiscal.signature).toMatch(/^[0-9A-F]{32}$/);
  });

  it("leaves sales unfiscalized while the provider is down, never calls them acknowledged, then catches up in order (NS before NR)", async () => {
    vsdc.localDown = true;
    const sale = saleEvent(IDS.till1, 1, rice, "2");
    const refund = refundEvent(IDS.till1, 2, sale as never, [{ lineNo: 1, quantity: "1" }]);
    const res = await post(b.app, IDS.till1, [sale, refund]).expect(201);
    expect(res.body.ackedThroughSeq).toBe(2); // the business event is accepted regardless of the fiscal device
    expect(await b.prisma.fiscalDocument.count()).toBe(0);
    const saleId = (sale.payload as { saleId: string }).saleId;
    expect((await get(`/admin/sales/${saleId}`)).body.fiscalStatus).toBe("pending");
    const st = (await get("/admin/fiscal")).body;
    expect(st.pending).toBe(2);
    expect(st.lastError.code).toBe("PROVIDER_UNREACHABLE");
    vsdc.localDown = false;
    expect((await fiscal.fiscalizePending()).issued).toBe(2);
    const docs = await b.prisma.fiscalDocument.findMany({ orderBy: { seqNo: "asc" } });
    expect(docs.map((d) => [d.kind, d.sourceType])).toEqual([["NS", "sale"], ["NR", "refund"]]);
    expect(docs[1]!.fiscalReceiptNo).toBeGreaterThan(docs[0]!.fiscalReceiptNo);
    expect((await get("/admin/fiscal")).body.pending).toBe(0);
  });

  it("fiscal documents are append-only", async () => {
    await post(b.app, IDS.till1, [saleEvent(IDS.till1, 1, rice, "1")]).expect(201);
    await expect(b.prisma.$executeRawUnsafe(`UPDATE fiscal_document SET signature='X'`)).rejects.toThrow();
    await expect(b.prisma.$executeRawUnsafe(`DELETE FROM fiscal_document`)).rejects.toThrow();
  });

  it("serves a till its own documents after a cursor, with provider health", async () => {
    await post(b.app, IDS.till1, [saleEvent(IDS.till1, 1, rice, "1"), saleEvent(IDS.till1, 2, rice, "1")]).expect(201);
    await post(b.app, IDS.till2, [saleEvent(IDS.till2, 1, rice, "1")]).expect(201);
    const r1 = (await request(b.app.getHttpServer()).get(`/api/v1/sync/terminals/${IDS.till1}/fiscal?after=0`).set(bearer(IDS.till1)).expect(200)).body;
    expect(r1.documents.map((d: { terminalSeq: number }) => d.terminalSeq)).toEqual([1, 2]);
    expect(r1.provider.reachable).toBe(true);
    expect(r1.provider.lastRraContactAt).toBeTruthy();
    const last = r1.documents.at(-1).cursor;
    const r2 = (await request(b.app.getHttpServer()).get(`/api/v1/sync/terminals/${IDS.till1}/fiscal?after=${last}`).set(bearer(IDS.till1)).expect(200)).body;
    expect(r2.documents).toHaveLength(0);
  });
});
