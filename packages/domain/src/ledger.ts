import { Decimal } from "decimal.js";
import { DecimalInput, dec, moneyString } from "./money.js";

/** Default chart of accounts (docs/02-schema-spec.md §5). Codes are stable identifiers; names are configuration in the database. */
export const ACCOUNTS = {
  CASH: "1010",
  INVENTORY: "1300",
  VAT_PAYABLE: "2100",
  OPENING_EQUITY: "3000",
  SALES_REVENUE: "4000",
  COGS: "5000",
  INVENTORY_ADJUSTMENTS: "5100",
  CASH_OVER_SHORT: "5200",
} as const;

export type PostingType = "sale" | "refund" | "adjustment" | "opening" | "till_variance";

export interface JournalLineDraft {
  account: string;
  debit: string;
  credit: string;
}

export interface JournalDraft {
  postingType: PostingType;
  lines: JournalLineDraft[];
}

const D0 = new Decimal(0);
const line = (account: string, debit: Decimal, credit: Decimal): JournalLineDraft => ({ account, debit: moneyString(debit), credit: moneyString(credit) });

/** Drops zero lines and merges nothing: every remaining line has exactly one positive side. */
function compact(postingType: PostingType, lines: JournalLineDraft[]): JournalDraft {
  const kept = lines.filter((l) => !dec(l.debit).isZero() || !dec(l.credit).isZero());
  assertBalanced({ postingType, lines: kept });
  return { postingType, lines: kept };
}

export function assertBalanced(entry: JournalDraft): void {
  let d = D0;
  let c = D0;
  for (const l of entry.lines) {
    const ld = dec(l.debit);
    const lc = dec(l.credit);
    if (ld.isNegative() || lc.isNegative()) throw new Error("Negative journal amount");
    if (ld.gt(0) && lc.gt(0)) throw new Error("A journal line must have exactly one side");
    d = d.plus(ld);
    c = c.plus(lc);
  }
  if (entry.lines.length < 2) throw new Error("Journal entry needs at least two lines");
  if (!d.eq(c)) throw new Error(`Unbalanced journal entry: debit ${d} != credit ${c}`);
}

/** Sale: Dr Cash (total), Cr Revenue (net of VAT), Cr VAT payable; Dr COGS, Cr Inventory at cost. */
export function postSale(input: { total: DecimalInput; taxTotal: DecimalInput; cost: DecimalInput }): JournalDraft {
  const total = dec(input.total);
  const tax = dec(input.taxTotal);
  const cost = dec(input.cost);
  return compact("sale", [
    line(ACCOUNTS.CASH, total, D0),
    line(ACCOUNTS.SALES_REVENUE, D0, total.minus(tax)),
    line(ACCOUNTS.VAT_PAYABLE, D0, tax),
    line(ACCOUNTS.COGS, cost, D0),
    line(ACCOUNTS.INVENTORY, D0, cost),
  ]);
}

/** Refund: exact mirror of the sale posting for the refunded amounts (cash out, revenue and VAT reversed, goods back at cost). */
export function postRefund(input: { total: DecimalInput; taxTotal: DecimalInput; cost: DecimalInput }): JournalDraft {
  const total = dec(input.total);
  const tax = dec(input.taxTotal);
  const cost = dec(input.cost);
  return compact("refund", [
    line(ACCOUNTS.SALES_REVENUE, total.minus(tax), D0),
    line(ACCOUNTS.VAT_PAYABLE, tax, D0),
    line(ACCOUNTS.CASH, D0, total),
    line(ACCOUNTS.INVENTORY, cost, D0),
    line(ACCOUNTS.COGS, D0, cost),
  ]);
}

/** Stock adjustment valued at cost: negative delta is a loss (Dr Adjustments, Cr Inventory); positive is a gain (reverse). */
export function postAdjustment(input: { value: DecimalInput }): JournalDraft {
  const v = dec(input.value);
  const abs = v.abs();
  return compact("adjustment", v.isNegative()
    ? [line(ACCOUNTS.INVENTORY_ADJUSTMENTS, abs, D0), line(ACCOUNTS.INVENTORY, D0, abs)]
    : [line(ACCOUNTS.INVENTORY, abs, D0), line(ACCOUNTS.INVENTORY_ADJUSTMENTS, D0, abs)]);
}

/** Till close variance = counted - expected. Over: Dr Cash, Cr Over/short. Short: Dr Over/short, Cr Cash. Zero variance posts nothing (returns null). */
export function postCashVariance(input: { variance: DecimalInput }): JournalDraft | null {
  const v = dec(input.variance);
  if (v.isZero()) return null;
  const abs = v.abs();
  return compact("till_variance", v.isPositive()
    ? [line(ACCOUNTS.CASH, abs, D0), line(ACCOUNTS.CASH_OVER_SHORT, D0, abs)]
    : [line(ACCOUNTS.CASH_OVER_SHORT, abs, D0), line(ACCOUNTS.CASH, D0, abs)]);
}

/** Opening stock: Dr Inventory, Cr Opening balance equity. */
export function postOpening(input: { value: DecimalInput }): JournalDraft {
  const v = dec(input.value);
  return compact("opening", [line(ACCOUNTS.INVENTORY, v, D0), line(ACCOUNTS.OPENING_EQUITY, D0, v)]);
}

/** Cost of a set of lines: sum(quantity * unitCost), unrounded to 4 dp as stored. */
export function costOf(lines: Array<{ quantity: DecimalInput; unitCost: DecimalInput }>): Decimal {
  return lines.reduce((a, l) => a.plus(dec(l.quantity).mul(dec(l.unitCost))), D0).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
}
