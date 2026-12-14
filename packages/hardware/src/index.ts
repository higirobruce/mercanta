import type { PricedSale } from "@mercanta/domain";

/** Device interfaces (FRD M04-R07). Real drivers and simulators implement the same contract. */
export interface PrinterAdapter {
  readonly kind: string;
  /** Resolves only when the bytes were handed to the device (or simulator). */
  print(job: Uint8Array): Promise<void>;
  /** Open cash drawer via printer kick pulse. */
  kickDrawer(): Promise<void>;
}

export interface ScannerAdapter {
  onScan(handler: (code: string) => void): () => void;
}

export interface FiscalBlock {
  status: "pending" | "acknowledged";
  lines?: string[];
}

export interface FiscalDocLines {
  kind: string; fiscalReceiptNo: number; receiptCounter: string; sdcId: string; sdcDateTime: string; internalData: string; signature: string; qrPayload: string;
}

const groups4 = (v: string) => v.replace(/(.{4})/g, "$1 ").trim();

/** Receipt lines for a provider-acknowledged fiscal document (S3 §7.24-7.29 fields). Only call with a stored provider response. */
export function fiscalLines(d: FiscalDocLines, issuedAfterSale: boolean): string[] {
  const out = [
    d.kind === "NR" ? "FISCAL REFUND (NR)" : "FISCAL RECEIPT (NS)",
    `Receipt no: ${d.fiscalReceiptNo}   Counter: ${d.receiptCounter}`,
    `SDC: ${d.sdcId}   ${d.sdcDateTime.replace("T", " ").slice(0, 19)}`,
    `Internal data: ${groups4(d.internalData)}`,
    `Signature: ${groups4(d.signature)}`,
    `QR: ${d.qrPayload}`,
  ];
  if (issuedAfterSale) out.push("Fiscalised after the sale; the first ticket was provisional");
  return out;
}

export interface ReceiptData {
  storeName: string;
  receiptNo: string;
  tillId: string;
  cashierId: string;
  dateTime: string;
  sale: PricedSale;
  tendered?: string;
  /** Per-tender lines (label, amount). When present they replace the single Cash line. */
  tenders?: Array<{ label: string; amount: string }>;
  change?: string;
  fiscal: FiscalBlock;
  /** Refund receipts reference the original sale (a refund is a cancellation of it, never an edit). */
  kind?: "sale" | "refund";
  originalReceiptNo?: string;
}

const ESC = 0x1b;
const GS = 0x1d;
const WIDTH = 48; // 80 mm printer, font A

function pad(left: string, right: string): string {
  const space = Math.max(1, WIDTH - left.length - right.length);
  return left + " ".repeat(space) + right;
}

function fmt(amount: string): string {
  const [i, f] = amount.split(".");
  const grouped = i!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (f ?? "").replace(/0+$/, "");
  return frac ? `${grouped}.${frac}` : grouped;
}

/** Renders a receipt as plain text lines (also used by the simulator for golden tests). */
export function renderReceiptText(r: ReceiptData): string[] {
  const out: string[] = [];
  out.push(r.storeName.slice(0, WIDTH));
  const refund = r.kind === "refund";
  if (refund) out.push(`*** REFUND of receipt ${r.originalReceiptNo} ***`);
  out.push(`Receipt ${r.receiptNo}`);
  out.push(`${r.dateTime}  Till ${r.tillId.slice(0, 8)}  Cashier ${r.cashierId}`);
  out.push("-".repeat(WIDTH));
  for (const l of r.sale.lines) {
    out.push(l.name.slice(0, WIDTH));
    out.push(pad(`  ${fmt(l.quantity)} ${l.unit} x ${fmt(l.unitPrice)} ${l.taxCode}`, fmt(l.lineTotal)));
  }
  out.push("-".repeat(WIDTH));
  out.push(pad((refund ? "REFUND TOTAL " : "TOTAL ") + r.sale.currency, fmt(r.sale.total)));
  for (const t of r.sale.taxSummary) out.push(pad(`  Tax ${t.taxCode} ${fmt(t.taxRate)}%`, fmt(t.taxAmount)));
  if (refund) out.push(pad("Cash refunded", fmt(r.sale.total)));
  if (!refund && r.tenders) for (const t of r.tenders) out.push(pad(t.label, fmt(t.amount)));
  else if (!refund && r.tendered) out.push(pad("Cash", fmt(r.tendered)));
  if (!refund && r.change) out.push(pad("Change", fmt(r.change)));
  out.push("-".repeat(WIDTH));
  // Never present an unacknowledged document as fiscalized.
  if (r.fiscal.status === "acknowledged" && r.fiscal.lines) out.push(...r.fiscal.lines);
  else out.push("NOT A FISCAL RECEIPT - fiscal submission pending");
  out.push("Thank you");
  return out;
}

/** Encodes receipt lines as ESC/POS bytes: init, text, feed, partial cut. */
export function encodeEscPos(lines: string[]): Uint8Array {
  const bytes: number[] = [ESC, 0x40]; // initialise
  for (const line of lines) for (const ch of Buffer.from(line + "\n", "latin1")) bytes.push(ch);
  bytes.push(ESC, 0x64, 4); // feed 4 lines
  bytes.push(GS, 0x56, 0x42, 0x00); // partial cut
  return Uint8Array.from(bytes);
}

/** Decodes the text content of an ESC/POS job produced by encodeEscPos (simulator side). */
export function decodeEscPosText(job: Uint8Array): string[] {
  const text: number[] = [];
  for (let i = 0; i < job.length; i++) {
    const b = job[i]!;
    if (b === ESC && job[i + 1] === 0x40) i += 1;
    else if (b === ESC && job[i + 1] === 0x64) i += 2;
    else if (b === GS && job[i + 1] === 0x56) i += 3;
    else if (b === ESC && job[i + 1] === 0x70) i += 4; // drawer pulse
    else text.push(b);
  }
  return Buffer.from(text).toString("latin1").split("\n").filter((_, idx, a) => !(idx === a.length - 1));
}

export interface PrintedJob { at: string; lines: string[]; bytes: number }

/** ESC/POS 80 mm printer simulator: records jobs; can be told to fail to test crash/retry paths. */
export class EscPosPrinterSimulator implements PrinterAdapter {
  readonly kind = "escpos-simulator";
  readonly jobs: PrintedJob[] = [];
  drawerKicks = 0;
  failNext = false;
  async print(job: Uint8Array): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("Printer offline (simulated)");
    }
    this.jobs.push({ at: new Date().toISOString(), lines: decodeEscPosText(job), bytes: job.length });
  }
  async kickDrawer(): Promise<void> {
    this.drawerKicks += 1;
  }
}

export async function printReceipt(printer: PrinterAdapter, r: ReceiptData): Promise<void> {
  await printer.print(encodeEscPos(renderReceiptText(r)));
}
