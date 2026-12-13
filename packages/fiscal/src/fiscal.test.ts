import { describe, expect, it } from "vitest";
import { FiscalError, MockVsdc, groups4, type FiscalRequest } from "./index.js";

const req = (id: string, kind: "NS" | "NR" = "NS", orig?: number): FiscalRequest => ({
  documentId: id, kind, localReceiptNo: "A1-000001", originalFiscalReceiptNo: orig, occurredAt: "2026-12-13T10:00:00Z", currency: "RWF", total: "1180",
  taxLines: [{ taxCode: "B", taxRate: "18.00", taxableAmount: "1000", taxAmount: "180" }], paymentCode: "01",
});

describe("MockVsdc", () => {
  it("is idempotent per document and numbers receipts sequentially", async () => {
    const v = new MockVsdc();
    const a = await v.submit(req("d1"));
    expect(await v.submit(req("d1"))).toEqual(a);
    const b = await v.submit(req("d2"));
    expect([a.fiscalReceiptNo, b.fiscalReceiptNo]).toEqual([1, 2]);
    expect(b.receiptCounter).toBe("2/2 NS");
    expect(a.qrPayload.split("#")).toHaveLength(6);
  });
  it("cancels an original once, only with a known reference", async () => {
    const v = new MockVsdc();
    const s = await v.submit(req("s"));
    await expect(v.submit(req("r0", "NR", 99))).rejects.toMatchObject({ code: "ORIGINAL_NOT_FOUND", retryable: false });
    const r = await v.submit(req("r1", "NR", s.fiscalReceiptNo));
    expect(r.receiptCounter).toBe("1/2 NR");
    await expect(v.submit(req("r2", "NR", s.fiscalReceiptNo))).rejects.toMatchObject({ code: "ALREADY_CANCELLED" });
  });
  it("fails retryably when the VSDC is down and stops after 24 h without RRA", async () => {
    let t = 1_000_000;
    const v = new MockVsdc({ now: () => t });
    v.localDown = true;
    await expect(v.submit(req("x"))).rejects.toBeInstanceOf(FiscalError);
    v.localDown = false;
    v.rraLinkUp = false;
    t += 23 * 3_600_000;
    await expect(v.submit(req("y"))).resolves.toBeTruthy();
    t += 2 * 3_600_000;
    await expect(v.submit(req("z"))).rejects.toMatchObject({ code: "WINDOW_EXPIRED", retryable: true });
    expect((await v.health()).lastRraContactAt).toBe(new Date(1_000_000).toISOString());
    v.rraLinkUp = true;
    await expect(v.submit(req("z"))).resolves.toBeTruthy();
  });
  it("groups signature text in 4s", () => { expect(groups4("ABCDEFGHIJ")).toBe("ABCD EFGH IJ"); });
});
