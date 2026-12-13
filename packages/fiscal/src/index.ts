import { createHmac } from "node:crypto";

/**
 * FiscalProvider: the only way Mercanta talks to a fiscal device (RRA VSDC).
 * Nothing here claims RRA compliance. The mock below only mimics the documented behaviour
 * (docs/requirements/fiscal-open-questions.md): a receipt number only exists after a provider response,
 * cancellations reference the original receipt, an original can be cancelled once, and the VSDC stops
 * issuing after 24 h without a link to RRA.
 */
export type FiscalKind = "NS" | "NR"; // normal sale / normal refund (S3 §5)

export interface FiscalTaxLine { taxCode: string; taxRate: string; taxableAmount: string; taxAmount: string }
export interface FiscalRequest {
  /** Our document id (sale or refund id): the idempotency key towards the provider. */
  documentId: string;
  kind: FiscalKind;
  /** Mercanta's own receipt number, carried for traceability only. */
  localReceiptNo: string;
  /** For NR: the fiscal receipt number issued for the original NS. */
  originalFiscalReceiptNo?: number;
  occurredAt: string;
  currency: string;
  total: string;
  taxLines: FiscalTaxLine[];
  /** RRA payment code (S2 §4.10): 01 = cash. */
  paymentCode: "01" | "02" | "03" | "04" | "05" | "06" | "07";
}

export interface FiscalResponse {
  providerId: string;
  sdcId: string;
  /** Receipt number assigned by the provider; counter is "n/total KIND". */
  fiscalReceiptNo: number;
  receiptCounter: string;
  sdcDateTime: string;
  internalData: string;
  signature: string;
  /** date#time#sdc#receiptNo#internalData#signature (S3 §7.29). */
  qrPayload: string;
}

export type FiscalErrorCode = "PROVIDER_UNREACHABLE" | "WINDOW_EXPIRED" | "ORIGINAL_NOT_FOUND" | "ALREADY_CANCELLED" | "REJECTED";
export class FiscalError extends Error {
  constructor(public code: FiscalErrorCode, message: string, /** true when retrying later can succeed */ public retryable: boolean) { super(message); }
}

export interface FiscalHealth {
  reachable: boolean;
  /** Last time the provider confirmed its own link to RRA. Drives the 24 h fiscal window. Null = never. */
  lastRraContactAt: string | null;
}

export interface FiscalProvider {
  readonly id: string;
  /** Idempotent per documentId: a repeat returns the original response. */
  submit(req: FiscalRequest): Promise<FiscalResponse>;
  health(): Promise<FiscalHealth>;
}

/** Groups of 4 characters as printed on receipts (S3 §7.27). */
export function groups4(s: string): string { return s.replace(/(.{4})/g, "$1 ").trim(); }

export interface MockVsdcOptions {
  sdcId?: string;
  secret?: string;
  now?: () => number;
  windowHours?: number;
}

/** In-memory VSDC simulator with fault injection. Deterministic signatures (HMAC), so tests can assert exact output. */
export class MockVsdc implements FiscalProvider {
  readonly id = "mock-vsdc";
  /** Fault switches for tests and demos. */
  localDown = false;
  /** false = the VSDC's link to RRA is down; the 24 h clock keeps running from the last contact. */
  rraLinkUp = true;
  private lastRra: number | null;
  private readonly responses = new Map<string, FiscalResponse>();
  private readonly byReceipt = new Map<number, string>();
  private readonly cancelled = new Set<number>();
  private counters: Record<FiscalKind, number> = { NS: 0, NR: 0 };
  private total = 0;
  private readonly o: Required<MockVsdcOptions>;

  constructor(opts: MockVsdcOptions = {}) {
    this.o = { sdcId: "SDC000000001", secret: "mock-vsdc-secret", now: Date.now, windowHours: 24, ...opts };
    this.lastRra = this.o.now();
  }

  private touch() { if (this.rraLinkUp) this.lastRra = this.o.now(); }

  async health(): Promise<FiscalHealth> {
    if (this.localDown) return { reachable: false, lastRraContactAt: this.lastRra ? new Date(this.lastRra).toISOString() : null };
    this.touch();
    return { reachable: true, lastRraContactAt: this.lastRra ? new Date(this.lastRra).toISOString() : null };
  }

  async submit(req: FiscalRequest): Promise<FiscalResponse> {
    if (this.localDown) throw new FiscalError("PROVIDER_UNREACHABLE", "VSDC is not reachable", true);
    const prior = this.responses.get(req.documentId);
    if (prior) return prior;
    this.touch();
    if (this.lastRra === null || this.o.now() - this.lastRra >= this.o.windowHours * 3_600_000) {
      throw new FiscalError("WINDOW_EXPIRED", `VSDC has had no RRA connectivity for ${this.o.windowHours} h and stops issuing receipt numbers`, true);
    }
    if (req.kind === "NR") {
      if (req.originalFiscalReceiptNo === undefined || !this.byReceipt.has(req.originalFiscalReceiptNo)) throw new FiscalError("ORIGINAL_NOT_FOUND", "Original receipt unknown to the VSDC", false);
      if (this.cancelled.has(req.originalFiscalReceiptNo)) throw new FiscalError("ALREADY_CANCELLED", "An original receipt can be cancelled only once", false);
    }
    const no = ++this.total;
    this.counters[req.kind] += 1;
    const sdcDateTime = new Date(this.o.now()).toISOString();
    const internalData = createHmac("sha256", this.o.secret).update(`int|${req.documentId}|${no}`).digest("hex").slice(0, 32).toUpperCase();
    const signature = createHmac("sha256", this.o.secret).update(`sig|${req.documentId}|${no}|${req.total}|${req.kind}|${internalData}`).digest("hex").slice(0, 32).toUpperCase();
    const d = sdcDateTime.replace(/[-:T]/g, "").slice(0, 14);
    const res: FiscalResponse = {
      providerId: this.id, sdcId: this.o.sdcId, fiscalReceiptNo: no,
      receiptCounter: `${this.counters[req.kind]}/${no} ${req.kind}`,
      sdcDateTime, internalData, signature,
      qrPayload: `${d.slice(0, 8)}#${d.slice(8)}#${this.o.sdcId}#${no}#${internalData}#${signature}`,
    };
    this.responses.set(req.documentId, res);
    this.byReceipt.set(no, req.documentId);
    if (req.kind === "NR") this.cancelled.add(req.originalFiscalReceiptNo!);
    return res;
  }
}
