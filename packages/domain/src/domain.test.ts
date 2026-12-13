import { describe, expect, it } from "vitest";
import { RWF, dec, priceSale, settleCash, windowStatus, canSell, uuidv7, idempotencyKey, FISCAL_WINDOW } from "./index.js";

const rice = { productId: "p1", sku: "RICE-5KG", name: "Rice 5kg", unit: "pc", taxCode: "A", taxRate: "0", unitPrice: "6500" };
const soda = { productId: "p2", sku: "SODA-500", name: "Soda 500ml", unit: "pc", taxCode: "B", taxRate: "18", unitPrice: "600" };
const meat = { productId: "p3", sku: "BEEF-KG", name: "Beef", unit: "kg", taxCode: "A", taxRate: "0", unitPrice: "5500" };

describe("money", () => {
  it("never accepts JS numbers", () => {
    expect(() => dec(1.5 as unknown as string)).toThrow();
  });
  it("avoids float error", () => {
    expect(dec("0.1").plus(dec("0.2")).toString()).toBe("0.3");
  });
});

describe("priceSale", () => {
  it("prices tax-inclusive lines and splits tax per category so totals add up exactly", () => {
    const s = priceSale([{ item: rice, quantity: "1" }, { item: soda, quantity: "3" }], RWF);
    expect(s.total).toBe("8300.0000");
    const b = s.taxSummary.find((t) => t.taxCode === "B")!;
    expect(b.total).toBe("1800.0000");
    expect(b.taxAmount).toBe("275.0000"); // 1800*18/118 = 274.58 -> 275
    expect(dec(s.subtotal).plus(s.taxTotal).toString()).toBe(dec(s.total).toString());
  });
  it("handles weighed quantities with decimals and rounds the line half-up", () => {
    const s = priceSale([{ item: meat, quantity: "0.333" }], RWF);
    expect(s.lines[0]!.lineTotal).toBe("1832.0000"); // 1831.5 -> 1832
    expect(s.lines[0]!.quantity).toBe("0.333000");
  });
  it("snapshots product data on the line", () => {
    const s = priceSale([{ item: soda, quantity: "1" }], RWF);
    expect(s.lines[0]).toMatchObject({ sku: "SODA-500", name: "Soda 500ml", unit: "pc", taxCode: "B", unitPrice: "600.0000" });
  });
  it("rejects empty carts and non-positive quantities", () => {
    expect(() => priceSale([], RWF)).toThrow();
    expect(() => priceSale([{ item: rice, quantity: "0" }], RWF)).toThrow();
  });
});

describe("settleCash", () => {
  it("computes change", () => {
    expect(settleCash("8300", "10000", RWF)).toEqual({ method: "cash", tendered: "10000.0000", change: "1700.0000", amount: "8300.0000" });
  });
  it("rejects short tender", () => {
    expect(() => settleCash("8300", "8000", RWF)).toThrow();
  });
});

describe("windows (ADR 007)", () => {
  const h = 3_600_000;
  it("fiscal window warns at 20h, critical at 22h, expires at 24h", () => {
    const t0 = 1_000_000_000;
    expect(windowStatus(t0, t0 + 10 * h, FISCAL_WINDOW).state).toBe("ok");
    expect(windowStatus(t0, t0 + 20 * h, FISCAL_WINDOW).state).toBe("warn");
    expect(windowStatus(t0, t0 + 22 * h, FISCAL_WINDOW).state).toBe("critical");
    expect(windowStatus(t0, t0 + 24 * h, FISCAL_WINDOW).state).toBe("expired");
  });
  it("blocks normal sales when the fiscal window expires, and when never synced", () => {
    const t0 = 1_000_000_000;
    expect(canSell(t0 + 25 * h, t0 + 24 * h, t0, { fiscalRequired: true })).toEqual({ blocked: true, reason: "FISCAL_WINDOW_EXPIRED" });
    expect(canSell(t0 + 73 * h, t0, t0 + 72 * h, { fiscalRequired: true })).toEqual({ blocked: true, reason: "OPERATIONAL_WINDOW_EXPIRED" });
    expect(canSell(t0, null, null)).toEqual({ blocked: true, reason: "OPERATIONAL_WINDOW_EXPIRED" });
    expect(canSell(t0 + h, t0, t0)).toEqual({ blocked: false });
  });
});

describe("ids", () => {
  it("uuidv7 is unique and time-ordered", () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_001);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
    expect(new Set(Array.from({ length: 1000 }, () => uuidv7())).size).toBe(1000);
  });
  it("builds idempotency keys", () => expect(idempotencyKey("t1", 7)).toBe("t1:7"));
});
