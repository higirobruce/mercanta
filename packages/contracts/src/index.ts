import { z } from "zod";

const decimalStr = z.string().regex(/^-?\d+(\.\d+)?$/, "decimal string");

export const SaleLineSchema = z.object({
  lineNo: z.number().int().positive(),
  productId: z.string().uuid(),
  sku: z.string().min(1),
  name: z.string().min(1),
  unit: z.string().min(1),
  quantity: decimalStr,
  unitPrice: decimalStr,
  taxCode: z.string().min(1),
  taxRate: decimalStr,
  lineTotal: decimalStr,
});

export const CashPaymentSchema = z.object({
  method: z.literal("cash"),
  tendered: decimalStr,
  change: decimalStr,
  amount: decimalStr,
});

export const SaleCompletedPayloadSchema = z.object({
  saleId: z.string().uuid(),
  tillId: z.string().uuid(),
  cashierId: z.string().min(1),
  receiptNo: z.string().min(1),
  currency: z.string().length(3),
  lines: z.array(SaleLineSchema).min(1),
  taxSummary: z.array(z.object({ taxCode: z.string(), taxRate: decimalStr, taxableAmount: decimalStr, taxAmount: decimalStr, total: decimalStr })),
  subtotal: decimalStr,
  taxTotal: decimalStr,
  total: decimalStr,
  payments: z.array(CashPaymentSchema).min(1),
});

export const TillEventSchema = z.object({
  eventType: z.literal("sale.completed"),
  eventId: z.string().uuid(),
  idempotencyKey: z.string().min(3),
  seq: z.number().int().positive(),
  occurredAt: z.string().datetime(),
  payload: SaleCompletedPayloadSchema,
});

export const EventBatchSchema = z.object({ events: z.array(TillEventSchema).min(1).max(200) });

export type SaleCompletedPayload = z.infer<typeof SaleCompletedPayloadSchema>;
export type TillEvent = z.infer<typeof TillEventSchema>;
export type EventBatch = z.infer<typeof EventBatchSchema>;

export interface EventResult {
  idempotencyKey: string;
  outcome: "accepted" | "duplicate" | "rejected";
  flags?: string[];
  error?: { code: string; detail: string };
}
export interface EventBatchResult {
  results: EventResult[];
  ackedThroughSeq: number;
}

export interface CatalogueDelta {
  cursor: string;
  products: Array<{
    productId: string; sku: string; name: string; unit: string; taxCode: string; taxRate: string; unitPrice: string; barcodes: string[];
  }>;
  serverTime: string;
}
