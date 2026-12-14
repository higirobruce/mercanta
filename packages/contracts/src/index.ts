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

/** Non-cash tender captured through a PaymentProvider (FRD M08). The intent must be captured on the store server before the till commits the sale. */
export const TenderPaymentSchema = z.object({
  method: z.enum(["momo_mtn", "momo_airtel", "card"]),
  amount: decimalStr,
  intentId: z.string().uuid(),
  reference: z.string().min(1),
});
export const PaymentLineSchema = z.union([CashPaymentSchema, TenderPaymentSchema]);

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
  payments: z.array(PaymentLineSchema).min(1),
  /** Till session (shift) the sale belongs to, and the credential bundle version the cashier logged in with (ADR 004). */
  sessionId: z.string().uuid().optional(),
  bundleVersion: z.string().optional(),
});

const eventBase = {
  eventId: z.string().uuid(),
  idempotencyKey: z.string().min(3),
  seq: z.number().int().positive(),
  occurredAt: z.string().datetime(),
};

export const SaleEventSchema = z.object({ eventType: z.literal("sale.completed"), ...eventBase, payload: SaleCompletedPayloadSchema });

export const SaleRefundedPayloadSchema = z.object({
  refundId: z.string().uuid(),
  originalSaleId: z.string().uuid(),
  originalReceiptNo: z.string().min(1),
  tillId: z.string().uuid(),
  cashierId: z.string().min(1),
  receiptNo: z.string().min(1),
  currency: z.string().length(3),
  lines: z.array(z.object({ lineNo: z.number().int().positive(), productId: z.string().uuid(), quantity: decimalStr, lineTotal: decimalStr, taxCode: z.string(), taxRate: decimalStr })).min(1),
  taxSummary: z.array(z.object({ taxCode: z.string(), taxRate: decimalStr, taxableAmount: decimalStr, taxAmount: decimalStr, total: decimalStr })),
  subtotal: decimalStr,
  taxTotal: decimalStr,
  total: decimalStr,
  payments: z.array(z.object({ method: z.literal("cash"), amount: decimalStr })).min(1),
  sessionId: z.string().uuid().optional(),
  bundleVersion: z.string().optional(),
  /** Supervisor or manager who approved the refund with their PIN. */
  approvedBy: z.string().optional(),
});
export const RefundEventSchema = z.object({ eventType: z.literal("sale.refunded"), ...eventBase, payload: SaleRefundedPayloadSchema });

export const SessionOpenedPayloadSchema = z.object({ sessionId: z.string().uuid(), tillId: z.string().uuid(), cashierId: z.string().min(1), openingFloat: decimalStr, bundleVersion: z.string().optional() });
export const SessionCashMovedPayloadSchema = z.object({ movementId: z.string().uuid(), sessionId: z.string().uuid(), tillId: z.string().uuid(), cashierId: z.string().min(1), direction: z.enum(["in", "out"]), amount: decimalStr, reason: z.string().min(1).max(200), approvedBy: z.string().optional() });
export const SessionClosedPayloadSchema = z.object({ sessionId: z.string().uuid(), tillId: z.string().uuid(), cashierId: z.string().min(1), counted: decimalStr, /** What the till computed; the server recomputes and the ledger uses the server's figure. */ expectedClaimed: decimalStr });
export const SessionOpenedEventSchema = z.object({ eventType: z.literal("session.opened"), ...eventBase, payload: SessionOpenedPayloadSchema });
export const SessionCashMovedEventSchema = z.object({ eventType: z.literal("session.cash_moved"), ...eventBase, payload: SessionCashMovedPayloadSchema });
export const SessionClosedEventSchema = z.object({ eventType: z.literal("session.closed"), ...eventBase, payload: SessionClosedPayloadSchema });

export const TillEventSchema = z.discriminatedUnion("eventType", [SaleEventSchema, RefundEventSchema, SessionOpenedEventSchema, SessionCashMovedEventSchema, SessionClosedEventSchema]);

export const EventBatchSchema = z.object({ events: z.array(TillEventSchema).min(1).max(200) });

export const ReservationRequestSchema = z.object({
  saleId: z.string().uuid(),
  lines: z.array(z.object({ productId: z.string().uuid(), quantity: decimalStr })).min(1),
});
export type ReservationRequest = z.infer<typeof ReservationRequestSchema>;
export interface ReservationConflict { code: "INSUFFICIENT_STOCK"; items: Array<{ productId: string; available: string; requested: string }> }

export interface StockSnapshot {
  serverTime: string;
  tillCount: number;
  items: Array<{ productId: string; onHand: string }>;
}

export type SaleCompletedPayload = z.infer<typeof SaleCompletedPayloadSchema>;
export type SaleRefundedPayload = z.infer<typeof SaleRefundedPayloadSchema>;
export type TillEvent = z.infer<typeof TillEventSchema>;
export type SaleEvent = z.infer<typeof SaleEventSchema>;
export type RefundEvent = z.infer<typeof RefundEventSchema>;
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
    productId: string; sku: string; name: string; unit: string; taxCode: string; taxRate: string; unitPrice: string; isStocked: boolean; barcodes: string[];
  }>;
  serverTime: string;
}

export type SessionOpenedPayload = z.infer<typeof SessionOpenedPayloadSchema>;
export type SessionCashMovedPayload = z.infer<typeof SessionCashMovedPayloadSchema>;
export type SessionClosedPayload = z.infer<typeof SessionClosedPayloadSchema>;

export type TenderPayment = z.infer<typeof TenderPaymentSchema>;
export type PaymentLine = z.infer<typeof PaymentLineSchema>;

export interface PaymentIntentView {
  intentId: string;
  method: "momo_mtn" | "momo_airtel" | "card";
  amount: string;
  /** initiated and pending: waiting for the customer. captured: money is ours. failed/cancelled: no money. pending_reconcile: outcome unknown, NOT paid. */
  status: "initiated" | "pending" | "captured" | "failed" | "cancelled" | "pending_reconcile";
  reference: string | null;
  reason: string | null;
}
