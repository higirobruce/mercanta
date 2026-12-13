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
export function priceSale(lines: CartLineInput[], currency: Currency): PricedSale {
  if (lines.length === 0) throw new Error("Sale has no lines");
  const out: SaleLine[] = [];
  const byTax = new Map<string, { rate: Decimal; total: Decimal }>();
  lines.forEach((l, i) => {
    const q = dec(l.quantity);
    if (q.lte(0)) throw new Error("Quantity must be positive");
    const price = dec(l.item.unitPrice);
    const lineTotal = roundMoney(q.mul(price), currency);
    out.push({
      lineNo: i + 1,
      productId: l.item.productId,
      sku: l.item.sku,
      name: l.item.name,
      unit: l.item.unit,
      quantity: qtyString(q),
      unitPrice: moneyString(price),
      taxCode: l.item.taxCode,
      taxRate: dec(l.item.taxRate).toFixed(2),
      lineTotal: moneyString(lineTotal),
    });
    const prev = byTax.get(l.item.taxCode);
    if (prev && !prev.rate.eq(dec(l.item.taxRate))) throw new Error(`Conflicting rates for tax code ${l.item.taxCode}`);
    byTax.set(l.item.taxCode, { rate: dec(l.item.taxRate), total: (prev?.total ?? new Decimal(0)).plus(lineTotal) });
  });
  const taxSummary: TaxSummaryRow[] = [];
  let taxTotal = new Decimal(0);
  let total = new Decimal(0);
  for (const code of [...byTax.keys()].sort()) {
    const { rate, total: catTotal } = byTax.get(code)!;
    const tax = roundMoney(catTotal.mul(rate).div(rate.plus(100)), currency);
    taxTotal = taxTotal.plus(tax);
    total = total.plus(catTotal);
    taxSummary.push({
      taxCode: code,
      taxRate: rate.toFixed(2),
      taxableAmount: moneyString(catTotal.minus(tax)),
      taxAmount: moneyString(tax),
      total: moneyString(catTotal),
    });
  }
  return {
    currency: currency.code,
    lines: out,
    taxSummary,
    subtotal: moneyString(total.minus(taxTotal)),
    taxTotal: moneyString(taxTotal),
    total: moneyString(total),
  };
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
