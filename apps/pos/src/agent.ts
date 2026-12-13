import type { CatalogueDelta, EventBatchResult, SaleCompletedPayload, TillEvent } from "@mercanta/contracts";
import { RWF, canSell, dec, idempotencyKey, priceSale, settleCash, uuidv7, windowStatus, FISCAL_WINDOW, OPERATIONAL_WINDOW, type CatalogueItem, type WindowConfig } from "@mercanta/domain";
import { printReceipt, type PrinterAdapter, type ReceiptData } from "@mercanta/hardware";
import { LocalStore, type CatalogueRow } from "./store.js";

export class SaleBlockedError extends Error {
  constructor(public reason: string) { super(`Sale blocked: ${reason}`); }
}
export class NotFoundError extends Error {}

export interface AgentOptions {
  tillId: string;
  deviceToken: string;
  apiBase: string;
  store: LocalStore;
  printer: PrinterAdapter;
  storeName?: string;
  cashierId?: string;
  now?: () => number;
  fetchFn?: typeof fetch;
  operationalWindow?: WindowConfig;
  fiscalWindow?: WindowConfig;
  /** When true, normal sales stop when the fiscal window expires (owner decision Q1). The fiscal window is confirmed by a successful server round trip (mock provider). */
  fiscalRequired?: boolean;
  batchSize?: number;
}

export interface CartInput { lines: Array<{ barcode?: string; sku?: string; quantity: string }>; tendered: string }

export class TillAgent {
  readonly o: Required<Omit<AgentOptions, "operationalWindow" | "fiscalWindow">> & Pick<AgentOptions, "operationalWindow" | "fiscalWindow">;
  /** Simulation switch: false makes every request fail as if the network were cut. */
  networkUp = true;
  lastError: string | null = null;
  private syncing: Promise<unknown> | null = null;

  constructor(opts: AgentOptions) {
    this.o = { storeName: "Demo Supermarket", cashierId: "cashier-1", now: Date.now, fetchFn: fetch, fiscalRequired: true, batchSize: 50, ...opts };
  }

  private get now() { return this.o.now(); }

  private async http<T>(path: string, init?: RequestInit): Promise<T> {
    if (!this.networkUp) throw new Error("network unreachable (simulated)");
    const res = await this.o.fetchFn(`${this.o.apiBase}/sync/terminals/${this.o.tillId}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${this.o.deviceToken}`, "content-type": "application/json", ...(init?.headers ?? {}) },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  // ---------- selling ----------
  lookup(code: string): CatalogueRow {
    const item = this.o.store.findByBarcode(code) ?? this.o.store.findBySku(code);
    if (!item) throw new NotFoundError(`Unknown barcode or SKU: ${code}`);
    return item;
  }

  state() {
    const s = this.o.store;
    const lastSync = s.getMeta("last_sync_at");
    const lastMs = lastSync ? Number(lastSync) : null;
    const op = windowStatus(lastMs, this.now, this.o.operationalWindow ?? OPERATIONAL_WINDOW);
    const fi = windowStatus(lastMs, this.now, this.o.fiscalWindow ?? FISCAL_WINDOW);
    return {
      tillId: this.o.tillId,
      online: this.networkUp && this.lastError === null,
      lastError: this.lastError,
      pending: s.pendingCount(),
      ackedThroughSeq: Number(s.getMeta("acked_through") ?? 0),
      lastSyncAt: lastMs ? new Date(lastMs).toISOString() : null,
      operationalWindow: op,
      fiscalWindow: fi,
      canSell: canSell(this.now, lastMs, lastMs, { operational: this.o.operationalWindow, fiscal: this.o.fiscalWindow, fiscalRequired: this.o.fiscalRequired }),
      catalogueSize: (s.db.prepare("SELECT COUNT(*) AS n FROM catalogue_item").get() as { n: number }).n,
    };
  }

  async sell(input: CartInput): Promise<{ seq: number; receiptNo: string; total: string; change: string; printed: boolean; receipt: ReceiptData }> {
    const lastMs = this.o.store.getMeta("last_sync_at");
    const block = canSell(this.now, lastMs ? Number(lastMs) : null, lastMs ? Number(lastMs) : null, { operational: this.o.operationalWindow, fiscal: this.o.fiscalWindow, fiscalRequired: this.o.fiscalRequired });
    if (block.blocked) throw new SaleBlockedError(block.reason);
    const cart = input.lines.map((l) => {
      const row = l.barcode ? this.lookup(l.barcode) : this.lookup(l.sku ?? "");
      const item: CatalogueItem = { productId: row.productId, sku: row.sku, name: row.name, unit: row.unit, taxCode: row.taxCode, taxRate: row.taxRate, unitPrice: row.unitPrice };
      return { item, quantity: dec(l.quantity) };
    });
    const priced = priceSale(cart, RWF);
    const pay = settleCash(priced.total, input.tendered, RWF);
    const occurredAt = new Date(this.now).toISOString();
    const saleId = uuidv7(this.now);
    let payload!: SaleCompletedPayload;
    const seq = this.o.store.commitSale((seq) => {
      payload = {
        saleId, tillId: this.o.tillId, cashierId: this.o.cashierId, receiptNo: `${this.o.tillId.slice(-2).toUpperCase()}-${String(seq).padStart(6, "0")}`, currency: priced.currency,
        lines: priced.lines, taxSummary: priced.taxSummary, subtotal: priced.subtotal, taxTotal: priced.taxTotal, total: priced.total, payments: [pay],
      };
      return { eventId: uuidv7(this.now), payload, occurredAt };
    }, occurredAt);
    // The sale is durable from here. Printing is best-effort and can be repeated.
    const receipt = this.receiptFor(payload, occurredAt);
    let printed = false;
    try {
      await printReceipt(this.o.printer, receipt);
      await this.o.printer.kickDrawer();
      printed = true;
    } catch {
      // printed stays false; the cashier can reprint from the sales list
    }
    void this.syncNow();
    return { seq, receiptNo: payload.receiptNo, total: payload.total, change: pay.change, printed, receipt };
  }

  private receiptFor(p: SaleCompletedPayload, occurredAt: string): ReceiptData {
    const pay = p.payments[0]!;
    return {
      storeName: this.o.storeName, receiptNo: p.receiptNo, tillId: p.tillId, cashierId: p.cashierId, dateTime: occurredAt.replace("T", " ").slice(0, 16),
      sale: { currency: p.currency, lines: p.lines, taxSummary: p.taxSummary, subtotal: p.subtotal, taxTotal: p.taxTotal, total: p.total },
      tendered: pay.tendered, change: pay.change,
      fiscal: { status: "pending" }, // no fiscal provider until Slice 3: never claim fiscalization
    };
  }

  async reprint(seq: number): Promise<void> {
    const ev = this.o.store.getEvent(seq);
    if (!ev) throw new NotFoundError(`No sale with seq ${seq}`);
    await printReceipt(this.o.printer, this.receiptFor(JSON.parse(ev.payload), ev.occurredAt));
  }

  recentSales() {
    return this.o.store.listEvents(20).map((e) => {
      const p = JSON.parse(e.payload) as SaleCompletedPayload;
      return { seq: e.seq, receiptNo: p.receiptNo, total: p.total, occurredAt: e.occurredAt, lines: p.lines.length };
    });
  }

  // ---------- syncing ----------
  /** Serialised: concurrent callers share one run. Never throws; failures are recorded and retried later. */
  syncNow(): Promise<unknown> {
    if (!this.syncing) this.syncing = this.runSync().finally(() => { this.syncing = null; });
    return this.syncing;
  }

  private async runSync(): Promise<void> {
    const s = this.o.store;
    let stalled = false;
    try {
      const cursor = s.getMeta("catalogue_cursor");
      const delta = await this.http<CatalogueDelta>(`/catalogue${cursor ? `?since=${encodeURIComponent(cursor)}` : ""}`);
      s.applyCatalogue(delta);
      for (;;) {
        const batch = s.pending(this.o.batchSize);
        if (batch.length === 0) break;
        const events: TillEvent[] = batch.map((e) => ({
          eventType: "sale.completed", eventId: e.eventId, idempotencyKey: idempotencyKey(this.o.tillId, e.seq), seq: e.seq, occurredAt: e.occurredAt, payload: JSON.parse(e.payload),
        }));
        let result: EventBatchResult;
        try {
          result = await this.http<EventBatchResult>("/events", { method: "POST", body: JSON.stringify({ events }) });
        } catch (e) {
          s.noteAttempt(batch.map((b) => b.seq), String(e));
          throw e;
        }
        // Only the server's contiguous cursor counts as delivered; anything beyond is resent (and answered "duplicate").
        const before = Number(s.getMeta("acked_through") ?? 0);
        if (result.ackedThroughSeq > before) {
          s.markAckedThrough(result.ackedThroughSeq);
          s.setMeta("acked_through", String(result.ackedThroughSeq));
        }
        if (result.ackedThroughSeq <= before) { stalled = true; break; } // no progress: avoid spinning, retry next cycle
      }
      if (stalled) throw new Error("server made no progress on the outbox");
      s.setMeta("last_sync_at", String(this.now)); // a full round trip succeeded: refresh windows
      this.lastError = null;
    } catch (e) {
      this.lastError = String(e instanceof Error ? e.message : e);
    }
  }

  startBackgroundSync(intervalMs = 5000): () => void {
    const t = setInterval(() => void this.syncNow(), intervalMs);
    void this.syncNow();
    return () => clearInterval(t);
  }
}
