import { describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";
import { ACCOUNTS, RWF, assertBalanced, costOf, dec, postAdjustment, postOpening, postRefund, postSale, priceRefund, priceSale } from "./index.js";

const sum = (e: { lines: { debit: string; credit: string }[] }, k: "debit" | "credit") => e.lines.reduce((a, l) => a.plus(l[k]), new Decimal(0));
const mk = (sku: string, price: string, taxCode: string, rate: string) => ({ productId: sku, sku, name: sku, unit: "pc", taxCode, taxRate: rate, unitPrice: price });

// Deterministic PRNG so failures are reproducible.
function rng(seed: number) { let s = seed; return () => (s = (s * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32; }

describe("posting rules always balance", () => {
  it("sale posting balances and splits revenue/VAT correctly", () => {
    const sale = priceSale([{ item: mk("a", "6500", "A", "0"), quantity: "1" }, { item: mk("b", "600", "B", "18"), quantity: "3" }], RWF);
    const j = postSale({ total: sale.total, taxTotal: sale.taxTotal, cost: "4100" });
    expect(sum(j, "debit").eq(sum(j, "credit"))).toBe(true);
    expect(j.lines.find((l) => l.account === ACCOUNTS.VAT_PAYABLE)!.credit).toBe("275.0000");
    expect(j.lines.find((l) => l.account === ACCOUNTS.CASH)!.debit).toBe("8300.0000");
  });
  it("refund, adjustment (loss and gain) and opening postings balance", () => {
    for (const j of [postRefund({ total: "1180", taxTotal: "180", cost: "500" }), postAdjustment({ value: "-250.5" }), postAdjustment({ value: "99" }), postOpening({ value: "12345.6789" })]) {
      expect(sum(j, "debit").eq(sum(j, "credit"))).toBe(true);
    }
  });
  it("random carts: sale then refund posts net to zero on every account", () => {
    const r = rng(42);
    for (let n = 0; n < 300; n++) {
      const lines = Array.from({ length: 1 + Math.floor(r() * 5) }, (_, i) => ({
        item: mk(`p${i}`, String(100 + Math.floor(r() * 9000)), r() < 0.5 ? "A" : "B", r() < 0.5 ? "0" : "18"),
        quantity: (0.25 + Math.floor(r() * 40) / 4).toString(),
      }));
      // tax code A must have one rate per cart: normalise
      const rate = new Map<string, string>();
      for (const l of lines) { rate.set(l.item.taxCode, rate.get(l.item.taxCode) ?? l.item.taxRate); l.item.taxRate = rate.get(l.item.taxCode)!; }
      const sale = priceSale(lines, RWF);
      expect(dec(sale.subtotal).plus(sale.taxTotal).eq(sale.total)).toBe(true);
      const cost = costOf(sale.lines.map((l) => ({ quantity: l.quantity, unitCost: dec(l.unitPrice).mul("0.7").toFixed(4) })));
      const s = postSale({ total: sale.total, taxTotal: sale.taxTotal, cost });
      const refund = priceRefund(sale.lines, new Map(), sale.lines.map((l) => ({ lineNo: l.lineNo, quantity: l.quantity })), RWF);
      expect(refund.total).toBe(sale.total); // full refund returns exactly the sale total
      expect(refund.taxTotal).toBe(sale.taxTotal);
      const rf = postRefund({ total: refund.total, taxTotal: refund.taxTotal, cost });
      const net = new Map<string, Decimal>();
      for (const l of [...s.lines, ...rf.lines]) net.set(l.account, (net.get(l.account) ?? new Decimal(0)).plus(l.debit).minus(l.credit));
      for (const [acct, v] of net) expect(v.isZero(), `account ${acct} net ${v}`).toBe(true);
    }
  });
  it("assertBalanced rejects unbalanced, negative and two-sided lines", () => {
    expect(() => assertBalanced({ postingType: "sale", lines: [{ account: "1", debit: "10.0000", credit: "0.0000" }, { account: "2", debit: "0.0000", credit: "9.0000" }] })).toThrow(/Unbalanced/);
    expect(() => assertBalanced({ postingType: "sale", lines: [{ account: "1", debit: "-1.0000", credit: "0.0000" }, { account: "2", debit: "0.0000", credit: "-1.0000" }] })).toThrow(/Negative/);
    expect(() => assertBalanced({ postingType: "sale", lines: [{ account: "1", debit: "5.0000", credit: "5.0000" }, { account: "2", debit: "0.0000", credit: "0.0000" }] })).toThrow(/exactly one side/);
  });
});

describe("priceRefund", () => {
  const sale = priceSale([{ item: mk("a", "700", "B", "18"), quantity: "3" }], RWF); // line total 2100
  it("partial refunds never exceed the original, and the last one takes the remainder exactly", () => {
    const first = priceRefund(sale.lines, new Map(), [{ lineNo: 1, quantity: "1" }], RWF);
    expect(first.total).toBe("700.0000");
    const done = new Map([[1, { quantity: dec("1"), amount: dec(first.total) }]]);
    const rest = priceRefund(sale.lines, done, [{ lineNo: 1, quantity: "2" }], RWF);
    expect(rest.total).toBe("1400.0000");
    expect(() => priceRefund(sale.lines, new Map([[1, { quantity: dec("3"), amount: dec("2100") }]]), [{ lineNo: 1, quantity: "1" }], RWF)).toThrow(/exceeds/);
  });
  it("rejects unknown lines, duplicates and non-positive quantities", () => {
    expect(() => priceRefund(sale.lines, new Map(), [{ lineNo: 9, quantity: "1" }], RWF)).toThrow(/no line/);
    expect(() => priceRefund(sale.lines, new Map(), [{ lineNo: 1, quantity: "1" }, { lineNo: 1, quantity: "1" }], RWF)).toThrow(/twice/);
    expect(() => priceRefund(sale.lines, new Map(), [{ lineNo: 1, quantity: "0" }], RWF)).toThrow();
  });
});

describe("till variance posting", () => {
  it("posts nothing for zero, Dr Cash/Cr Over-short when over, the reverse when short; always balanced", async () => {
    const { postCashVariance } = await import("./ledger.js");
    expect(postCashVariance({ variance: "0" })).toBeNull();
    const over = postCashVariance({ variance: "250" })!;
    expect(over.lines.map((l) => [l.account, dec(l.debit).gt(0) ? "D" : "C"])).toEqual([["1010", "D"], ["5200", "C"]]);
    const short = postCashVariance({ variance: "-100" })!;
    expect(short.lines.map((l) => [l.account, dec(l.debit).gt(0) ? "D" : "C"])).toEqual([["5200", "D"], ["1010", "C"]]);
    assertBalanced(short);
  });
});

describe("goods receipt and costing", () => {
  it("posts Dr Inventory / Cr GRNI and balances", async () => {
    const { postGoodsReceipt } = await import("./ledger.js");
    const d = postGoodsReceipt({ value: "12345" });
    expect(d.lines.map((l) => l.account)).toEqual(["1300", "2000"]);
    assertBalanced(d);
  });
  it("weighted average cost", async () => {
    const { weightedAverageCost } = await import("./ledger.js");
    expect(weightedAverageCost({ onHandQty: "10", currentCost: "100", inQty: "10", inCost: "200" })).toBe("150.0000");
    expect(weightedAverageCost({ onHandQty: "0", currentCost: "100", inQty: "5", inCost: "200" })).toBe("200.0000");
    expect(weightedAverageCost({ onHandQty: "-3", currentCost: "100", inQty: "5", inCost: "200" })).toBe("200.0000");
    expect(weightedAverageCost({ onHandQty: "3", currentCost: "100", inQty: "1", inCost: "133.3333" })).toBe("108.3333");
    expect(() => weightedAverageCost({ onHandQty: "1", currentCost: "1", inQty: "0", inCost: "1" })).toThrow();
  });
});

describe("split tender", () => {
  it("settleSplit: non-cash first, cash covers the rest, change only from cash", async () => {
    const { settleSplit } = await import("./index.js");
    const t = { method: "momo_mtn" as const, amount: "3000", intentId: "i", reference: "R" };
    const r = settleSplit("7700", [t], "5000", RWF);
    expect(r.payments.map((p) => [p.method, Number(p.amount)])).toEqual([["momo_mtn", 3000], ["cash", 4700]]);
    expect(Number(r.change)).toBe(300);
    expect(settleSplit("3000", [t], undefined, RWF).payments).toHaveLength(1);
    expect(() => settleSplit("3000", [t], "100", RWF)).toThrow();
    expect(() => settleSplit("2000", [t], undefined, RWF)).toThrow(/exceed/);
    expect(() => settleSplit("7700", [t], "4000", RWF)).toThrow(/less than/);
  });
  it("postSale with tenders debits the right clearing accounts and balances", async () => {
    const d = postSale({ total: "7700", taxTotal: "183", cost: "5000", tenders: [{ method: "momo_mtn", amount: "3000" }, { method: "momo_airtel", amount: "1000" }, { method: "card", amount: "500" }, { method: "cash", amount: "3200" }] });
    assertBalanced(d);
    const dr = Object.fromEntries(d.lines.filter((l) => dec(l.debit).gt(0)).map((l) => [l.account, dec(l.debit).toString()]));
    expect(dr).toMatchObject({ "1010": "3200", "1020": "4000", "1030": "500", "5000": "5000" });
    expect(() => postSale({ total: "100", taxTotal: "0", cost: "0", tenders: [{ method: "cash", amount: "90" }] })).toThrow();
  });
});
