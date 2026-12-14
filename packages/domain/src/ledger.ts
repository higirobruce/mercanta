import { Decimal } from "decimal.js";
import { DecimalInput, dec, moneyString } from "./money.js";

/** Default chart of accounts (docs/02-schema-spec.md §5). Codes are stable identifiers; names are configuration in the database. */
export const ACCOUNTS = {
  CASH: "1010",
  MOBILE_MONEY_CLEARING: "1020",
  CARD_CLEARING: "1030",
  INVENTORY: "1300",
  GRNI: "2000",
  VAT_PAYABLE: "2100",
  OPENING_EQUITY: "3000",
  SALES_REVENUE: "4000",
  COGS: "5000",
  INVENTORY_ADJUSTMENTS: "5100",
  CASH_OVER_SHORT: "5200",
} as const;

export type PostingType = "sale" | "refund" | "adjustment" | "opening" | "till_variance" | "goods_receipt";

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
export type TenderMethod = "cash" | "momo_mtn" | "momo_airtel" | "card";
const TENDER_ACCOUNT: Record<TenderMethod, string> = { cash: ACCOUNTS.CASH, momo_mtn: ACCOUNTS.MOBILE_MONEY_CLEARING, momo_airtel: ACCOUNTS.MOBILE_MONEY_CLEARING, card: ACCOUNTS.CARD_CLEARING };

/** Sale: Dr tender accounts (cash / mobile-money clearing / card clearing; default all cash), Cr Revenue (net of VAT), Cr VAT payable; Dr COGS, Cr Inventory at cost. */
export function postSale(input: { total: DecimalInput; taxTotal: DecimalInput; cost: DecimalInput; tenders?: Array<{ method: TenderMethod; amount: DecimalInput }> }): JournalDraft {
  const total = dec(input.total);
  const tax = dec(input.taxTotal);
  const cost = dec(input.cost);
  let debit: JournalLineDraft[];
  if (input.tenders) {
    const sum = input.tenders.reduce((a, t) => a.plus(dec(t.amount)), D0);
    if (!sum.eq(total)) throw new Error(`Tenders ${sum} do not equal sale total ${total}`);
    const byAcct = new Map<string, Decimal>();
    for (const t of input.tenders) byAcct.set(TENDER_ACCOUNT[t.method], (byAcct.get(TENDER_ACCOUNT[t.method]) ?? D0).plus(dec(t.amount)));
    debit = [...byAcct.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([acct, amt]) => line(acct, amt, D0));
  } else debit = [line(ACCOUNTS.CASH, total, D0)];
  return compact("sale", [
    ...debit,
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

/** Goods receipt: Dr Inventory, Cr Goods received not invoiced (cleared by the supplier invoice posting, later slice). */
export function postGoodsReceipt(input: { value: DecimalInput }): JournalDraft {
  const v = dec(input.value);
  return compact("goods_receipt", [line(ACCOUNTS.INVENTORY, v, D0), line(ACCOUNTS.GRNI, D0, v)]);
}

/** Weighted-average cost after a receipt (M06-R07). With no (or negative) stock on hand the incoming cost is the new cost. Rounded half-up to 4 dp. */
export function weightedAverageCost(input: { onHandQty: DecimalInput; currentCost: DecimalInput; inQty: DecimalInput; inCost: DecimalInput }): string {
  const q0 = dec(input.onHandQty);
  const inQ = dec(input.inQty);
  if (!inQ.gt(0)) throw new Error("Received quantity must be positive");
  if (!q0.gt(0)) return dec(input.inCost).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
  const total = q0.mul(dec(input.currentCost)).plus(inQ.mul(dec(input.inCost)));
  return total.div(q0.plus(inQ)).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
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
