import { Decimal } from "decimal.js";
import { Currency, DecimalInput, dec, moneyString, qtyString, roundMoney } from "./money.js";

export interface CatalogueItem {
  productId: string;
  sku: string;
  name: string;
  unit: string;
  /** Tax category code (A, B, C, D). */
  taxCode: string;
  /** Tax rate in percent, e.g. "18.00". */
  taxRate: string;
  /** Unit price, tax-inclusive, decimal string. */
  unitPrice: string;
}

export interface CartLineInput {
  item: CatalogueItem;
  quantity: DecimalInput;
}

/** Snapshot of everything needed to reproduce a sale line years later (ADR 006). */
export interface SaleLine {
  lineNo: number;
  productId: string;
  sku: string;
  name: string;
  unit: string;
  quantity: string;
  unitPrice: string;
  taxCode: string;
  taxRate: string;
  lineTotal: string;
}

export interface TaxSummaryRow {
  taxCode: string;
  taxRate: string;
  taxableAmount: string;
  taxAmount: string;
  total: string;
}

export interface PricedSale {
  currency: string;
  lines: SaleLine[];
  taxSummary: TaxSummaryRow[];
  subtotal: string;
  taxTotal: string;
  total: string;
}

/**
 * Prices a cart. Prices are tax-inclusive. Line totals round half-up to the currency precision;
 * tax is computed per tax category on the category total (as fiscal receipts report A-D totals),
 * so that sum(taxable) + sum(tax) == total exactly.
 */
export interface TaxInput { taxCode: string; taxRate: string; lineTotal: Decimal }

/** Per-category tax split on tax-inclusive totals; sum(taxable)+sum(tax) == sum(total) exactly. */
export function summarizeTax(rows: TaxInput[], currency: Currency): { taxSummary: TaxSummaryRow[]; subtotal: string; taxTotal: string; total: string } {
  const byTax = new Map<string, { rate: Decimal; total: Decimal }>();
  for (const r of rows) {
    const rate = dec(r.taxRate);
    const prev = byTax.get(r.taxCode);
    if (prev && !prev.rate.eq(rate)) throw new Error(`Conflicting rates for tax code ${r.taxCode}`);
    byTax.set(r.taxCode, { rate, total: (prev?.total ?? new Decimal(0)).plus(r.lineTotal) });
  }
  const taxSummary: TaxSummaryRow[] = [];
  let taxTotal = new Decimal(0);
  let total = new Decimal(0);
  for (const code of [...byTax.keys()].sort()) {
    const { rate, total: catTotal } = byTax.get(code)!;
    const tax = roundMoney(catTotal.mul(rate).div(rate.plus(100)), currency);
    taxTotal = taxTotal.plus(tax);
    total = total.plus(catTotal);
    taxSummary.push({ taxCode: code, taxRate: rate.toFixed(2), taxableAmount: moneyString(catTotal.minus(tax)), taxAmount: moneyString(tax), total: moneyString(catTotal) });
  }
  return { taxSummary, subtotal: moneyString(total.minus(taxTotal)), taxTotal: moneyString(taxTotal), total: moneyString(total) };
}

/**
 * Prices a cart. Prices are tax-inclusive. Line totals round half-up to the currency precision;
 * tax is computed per tax category on the category total (as fiscal receipts report A-D totals).
 */
export function priceSale(lines: CartLineInput[], currency: Currency): PricedSale {
  if (lines.length === 0) throw new Error("Sale has no lines");
  const out: SaleLine[] = [];
  const rows: TaxInput[] = [];
  lines.forEach((l, i) => {
    const q = dec(l.quantity);
    if (q.lte(0)) throw new Error("Quantity must be positive");
    const price = dec(l.item.unitPrice);
    const lineTotal = roundMoney(q.mul(price), currency);
    out.push({
      lineNo: i + 1, productId: l.item.productId, sku: l.item.sku, name: l.item.name, unit: l.item.unit,
      quantity: qtyString(q), unitPrice: moneyString(price), taxCode: l.item.taxCode, taxRate: dec(l.item.taxRate).toFixed(2), lineTotal: moneyString(lineTotal),
    });
    rows.push({ taxCode: l.item.taxCode, taxRate: l.item.taxRate, lineTotal });
  });
  return { currency: currency.code, lines: out, ...summarizeTax(rows, currency) };
}

export interface RefundLine {
  lineNo: number;
  productId: string;
  quantity: string;
  lineTotal: string;
  taxCode: string;
  taxRate: string;
}
export interface PricedRefund {
  currency: string;
  lines: RefundLine[];
  taxSummary: TaxSummaryRow[];
  subtotal: string;
  taxTotal: string;
  total: string;
}

/**
 * Prices a (partial) refund against the original sale's snapshot lines. Prices come from the sale line, never the current catalogue.
 * Refunding the full remaining quantity of a line returns exactly the remaining amount, so repeated partial refunds never exceed the original.
 */
export function priceRefund(
  original: SaleLine[],
  alreadyRefunded: Map<number, { quantity: Decimal; amount: Decimal }>,
  requested: Array<{ lineNo: number; quantity: DecimalInput }>,
  currency: Currency,
): PricedRefund {
  if (requested.length === 0) throw new Error("Refund has no lines");
  const seen = new Set<number>();
  const out: RefundLine[] = [];
  const rows: TaxInput[] = [];
  for (const r of requested) {
    if (seen.has(r.lineNo)) throw new Error(`Line ${r.lineNo} listed twice`);
    seen.add(r.lineNo);
    const line = original.find((l) => l.lineNo === r.lineNo);
    if (!line) throw new Error(`Original sale has no line ${r.lineNo}`);
    const q = dec(r.quantity);
    if (q.lte(0)) throw new Error("Refund quantity must be positive");
    const done = alreadyRefunded.get(r.lineNo) ?? { quantity: new Decimal(0), amount: new Decimal(0) };
    const remainingQty = dec(line.quantity).minus(done.quantity);
    if (q.gt(remainingQty)) throw new Error(`Refund quantity exceeds remaining quantity for line ${r.lineNo}`);
    const remainingAmount = dec(line.lineTotal).minus(done.amount);
    const amount = q.eq(remainingQty) ? remainingAmount : roundMoney(q.mul(dec(line.unitPrice)), currency);
    if (amount.gt(remainingAmount)) throw new Error(`Refund amount exceeds remaining amount for line ${r.lineNo}`);
    out.push({ lineNo: line.lineNo, productId: line.productId, quantity: qtyString(q), lineTotal: moneyString(amount), taxCode: line.taxCode, taxRate: line.taxRate });
    rows.push({ taxCode: line.taxCode, taxRate: line.taxRate, lineTotal: amount });
  }
  return { currency: currency.code, lines: out, ...summarizeTax(rows, currency) };
}

export interface CashPayment {
  method: "cash";
  tendered: string;
  change: string;
  amount: string;
}

/** Cash tender: tendered must cover the total; change is exact. */
export function settleCash(total: DecimalInput, tendered: DecimalInput, currency: Currency): CashPayment {
  const t = roundMoney(tendered, currency);
  const tot = dec(total);
  if (t.lt(tot)) throw new Error("Tendered amount is less than total");
  return { method: "cash", tendered: moneyString(t), change: moneyString(t.minus(tot)), amount: moneyString(tot) };
}

export interface TenderInput { method: "momo_mtn" | "momo_airtel" | "card"; amount: DecimalInput; intentId: string; reference: string }
export interface TenderPaymentLine { method: "momo_mtn" | "momo_airtel" | "card"; amount: string; intentId: string; reference: string }

/**
 * Split tender: captured non-cash tenders first, cash covers the remainder (change from cash only).
 * Non-cash may not exceed the total (no cash-back on mobile money). Cash tendered must cover the remainder; when nothing remains no cash line exists.
 */
export function settleSplit(total: DecimalInput, tenders: TenderInput[], cashTendered: DecimalInput | undefined, currency: Currency): { payments: Array<TenderPaymentLine | CashPayment>; change: string } {
  const tot = dec(total);
  let non = new Decimal(0);
  const lines: TenderPaymentLine[] = tenders.map((t) => {
    const a = roundMoney(t.amount, currency);
    if (!a.gt(0)) throw new Error("Tender amount must be positive");
    non = non.plus(a);
    return { method: t.method, amount: moneyString(a), intentId: t.intentId, reference: t.reference };
  });
  if (non.gt(tot)) throw new Error("Non-cash tenders exceed the total");
  const remaining = tot.minus(non);
  if (remaining.isZero()) {
    if (cashTendered !== undefined && !dec(cashTendered).isZero()) throw new Error("Cash given although the sale is fully paid by other tenders");
    return { payments: lines, change: moneyString(new Decimal(0)) };
  }
  const cash = settleCash(remaining, cashTendered ?? "0", currency);
  return { payments: [...lines, cash], change: cash.change };
}
