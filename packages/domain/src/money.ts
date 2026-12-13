import { Decimal } from "decimal.js";

// Never use JS numbers for money or quantity (ADR 006). Decimal strings in, Decimal strings out.
Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export type DecimalInput = string | Decimal;
export type { Decimal };

const DECIMAL_RE = /^-?\d+(\.\d+)?$/;

export function dec(value: DecimalInput): Decimal {
  if (value instanceof Decimal) return value;
  if (typeof value !== "string" || !DECIMAL_RE.test(value)) {
    throw new TypeError(`Invalid decimal string: ${String(value)}`);
  }
  return new Decimal(value);
}

export interface Currency {
  code: string;
  /** Number of minor-unit digits (RWF = 0). Configuration, never hardcoded in logic. */
  decimals: number;
}

export const RWF: Currency = { code: "RWF", decimals: 0 };

/** Round half-up to the currency precision. */
export function roundMoney(value: DecimalInput, currency: Currency): Decimal {
  return dec(value).toDecimalPlaces(currency.decimals, Decimal.ROUND_HALF_UP);
}

/** Canonical string for storage/wire: fixed 4 decimals for money (NUMERIC(18,4)). */
export function moneyString(value: DecimalInput): string {
  return dec(value).toFixed(4);
}

/** Canonical string for quantities (NUMERIC(18,6)). */
export function qtyString(value: DecimalInput): string {
  return dec(value).toFixed(6);
}
