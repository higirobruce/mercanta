import type { FiscalDocLines } from "@mercanta/hardware";
import type { CatalogueDelta, EventBatchResult, PaymentIntentView, SaleCompletedPayload, SaleRefundedPayload, StockSnapshot, TillEvent } from "@mercanta/contracts";
import { Decimal } from "decimal.js";
import { afterFailure, isLocked, roleRank, verifyBundle, verifyPin, type BundleCashier, type Role, type SignedBundle } from "@mercanta/auth";
import { RWF, canSell, dec, idempotencyKey, priceRefund, priceSale, qtyString, settleCash, settleSplit, uuidv7, windowStatus, FISCAL_WINDOW, OPERATIONAL_WINDOW, type CatalogueItem, type WindowConfig } from "@mercanta/domain";
import { fiscalLines, printReceipt, type PrinterAdapter, type ReceiptData } from "@mercanta/hardware";
import { LocalStore, type CatalogueRow } from "./store.js";

export class SaleBlockedError extends Error {
  constructor(public reason: string) { super(`Sale blocked: ${reason}`); }
}
export class NotFoundError extends Error {}
/** Non-cash payments need the store server (ADR 015): offline the till offers cash only. */
export class PaymentOfflineError extends Error {
  constructor() { super("Mobile money and card need the store server. Take cash, or wait until the connection is back."); }
}
/** The payment is not in a state that allows the sale to complete. */
export class PaymentNotCapturedError extends Error {
  constructor(public intentId: string, public status: string) { super(`Payment ${intentId} is ${status}, not captured. Do not complete the sale.`); }
}
const TENDER_LABEL: Record<string, string> = { cash: "Cash", momo_mtn: "MTN MoMo", momo_airtel: "Airtel Money", card: "Card" };
/** Login, session and approval failures. `code` is stable for the UI. */
export class AuthError extends Error {
  constructor(public code: "LOGIN_REQUIRED" | "SESSION_REQUIRED" | "NO_CREDENTIALS" | "CREDENTIALS_STALE" | "BAD_PIN" | "LOCKED" | "UNKNOWN_USER" | "INACTIVE" | "APPROVAL_REQUIRED" | "NOT_ALLOWED" | "SESSION_OPEN" | "KEY_MISMATCH", message: string, public extra: Record<string, unknown> = {}) { super(message); }
}
export interface LoggedIn { id: string; name: string; role: Role }
export interface TillSessionState { sessionId: string; cashierId: string; openedAt: string; openingFloat: string; bundleVersion: string }
/** Stock refusal: from the store server (online) or from the till's conservative offline share (ADR 012). */
export class StockRefusedError extends Error {
  constructor(public code: "INSUFFICIENT_STOCK" | "OFFLINE_STOCK_LIMIT", public items: Array<{ sku: string; name: string; available: string; requested: string }>) {
    super(`${code}: ${items.map((i) => `${i.name} (available ${i.available}, requested ${i.requested})`).join("; ")}`);
  }
}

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
  /** When true, normal sales stop when the fiscal window expires (owner decision Q1). The fiscal window follows the provider's last confirmed RRA contact, as reported by the store server. */
  fiscalRequired?: boolean;
  batchSize?: number;
  /** When true a cashier must be logged in with an open till session to sell or refund (ADR 004). Off by default for library/tests; the till CLI turns it on. */
  requireLogin?: boolean;
}

export interface RefundInput { seq: number; lines: Array<{ lineNo: number; quantity: string }>; /** Supervisor or manager approving with their own PIN (required when logins are required). */ approver?: { id: string; pin: string } }
export interface CartInput {
  lines: Array<{ barcode?: string; sku?: string; quantity: string }>;
  /** Cash handed over. May be omitted/"0" when captured non-cash tenders cover the whole total. */
  tendered?: string;
  /** Intents already captured through `startPayment`; the server is asked again before the sale commits. */
  intentIds?: string[];
}

export class TillAgent {
  readonly o: Required<Omit<AgentOptions, "operationalWindow" | "fiscalWindow">> & Pick<AgentOptions, "operationalWindow" | "fiscalWindow">;
  /** Simulation switch: false makes every request fail as if the network were cut. */
  networkUp = true;
  lastError: string | null = null;
  private syncing: Promise<unknown> | null = null;

  constructor(opts: AgentOptions) {
    this.o = { storeName: "Demo Supermarket", cashierId: "cashier-1", now: Date.now, fetchFn: fetch, fiscalRequired: true, batchSize: 50, requireLogin: false, ...opts };
  }

  private get now() { return this.o.now(); }
  private cur: LoggedIn | null = null;

  // ---------- cashier login, sessions, approvals (ADR 004) ----------
  private signed(): SignedBundle | null {
    const raw = this.o.store.getMeta("credential_bundle");
    return raw ? (JSON.parse(raw) as SignedBundle) : null;
  }
  /** Cashiers on the login screen: names and roles only, never hashes. */
  cashiers() {
    const b = this.signed();
    return (b?.bundle.cashiers ?? []).filter((c) => c.active).map((c) => ({ id: c.id, name: c.name, role: c.role }));
  }
  /** Verifies the stored bundle (signature against the pinned key, validity period) and the PIN, with persisted lockout. */
  private checkPin(cashierId: string, pin: string, minRole: Role = "cashier"): BundleCashier & { bundleVersion: string } {
    const sb = this.signed();
    const pinned = this.o.store.getMeta("credential_pubkey");
    if (!sb || !pinned) throw new AuthError("NO_CREDENTIALS", "No credential bundle yet: connect once to enable logins");
    if (!verifyBundle(sb, pinned)) throw new AuthError("KEY_MISMATCH", "Stored credentials failed signature verification");
    if (this.now >= Date.parse(sb.bundle.validUntil)) throw new AuthError("CREDENTIALS_STALE", "Credentials are older than the offline window: connect to refresh");
    const c = sb.bundle.cashiers.find((x) => x.id === cashierId);
    if (!c) throw new AuthError("UNKNOWN_USER", "Unknown user");
    if (!c.active) throw new AuthError("INACTIVE", "This user has been deactivated");
    const lock = this.o.store.getLock(c.id);
    if (isLocked(lock, this.now)) throw new AuthError("LOCKED", "Too many wrong PINs; try again later", { lockedUntil: new Date(lock.lockedUntilMs!).toISOString() });
    if (!verifyPin(pin, c.pin)) {
      const next = afterFailure(lock, this.now);
      this.o.store.setLock(c.id, next);
      if (isLocked(next, this.now)) throw new AuthError("LOCKED", "Too many wrong PINs; locked for 15 minutes", { lockedUntil: new Date(next.lockedUntilMs!).toISOString() });
      throw new AuthError("BAD_PIN", "Wrong PIN", { attemptsLeft: 5 - next.failures });
    }
    this.o.store.setLock(c.id, { failures: 0, lockedUntilMs: null });
    if (roleRank[c.role] < roleRank[minRole]) throw new AuthError("NOT_ALLOWED", `Requires ${minRole}`);
    return { ...c, bundleVersion: sb.version };
  }
  login(cashierId: string, pin: string): LoggedIn {
    const c = this.checkPin(cashierId, pin);
    this.cur = { id: c.id, name: c.name, role: c.role };
    return this.cur;
  }
  logout() { this.cur = null; }
  get loggedIn(): LoggedIn | null { return this.cur; }

  currentSession(): TillSessionState | null {
    const raw = this.o.store.getMeta("current_session");
    return raw ? (JSON.parse(raw) as TillSessionState) : null; // "" (closed) is falsy
  }
  /** Non-cash payments: online only. Returns the server's view of the intent. */
  private async paymentCall<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    if (!this.networkUp) throw new PaymentOfflineError();
    let res: Response;
    try {
      res = await this.o.fetchFn(`${this.o.apiBase}/sync/terminals/${this.o.tillId}${path}`, {
        method, headers: { authorization: `Bearer ${this.o.deviceToken}`, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch { throw new PaymentOfflineError(); }
    const json = (await res.json().catch(() => ({}))) as T & { message?: string };
    if (!res.ok) throw new Error(json.message ?? `Payment request failed (${res.status})`);
    return json;
  }

  async startPayment(input: { method: PaymentIntentView["method"]; amount: string; msisdn?: string; intentId?: string }): Promise<PaymentIntentView> {
    this.requireSession();
    return this.paymentCall<PaymentIntentView>("POST", "/payments", { intentId: input.intentId ?? uuidv7(this.now), method: input.method, amount: input.amount, ...(input.msisdn ? { msisdn: input.msisdn } : {}) });
  }
  paymentStatus(intentId: string) { return this.paymentCall<PaymentIntentView>("GET", `/payments/${intentId}`); }
  cancelPayment(intentId: string) { return this.paymentCall<PaymentIntentView>("POST", `/payments/${intentId}/cancel`, {}); }

  private requireSession(): { cashierId: string; session: TillSessionState | null } {
    if (!this.o.requireLogin) return { cashierId: this.o.cashierId, session: this.currentSession() };
    if (!this.cur) throw new AuthError("LOGIN_REQUIRED", "Log in first");
    const session = this.currentSession();
    if (!session) throw new AuthError("SESSION_REQUIRED", "Open a till session first");
    return { cashierId: this.cur.id, session };
  }

  openSession(openingFloat: string): TillSessionState {
    if (!this.cur) throw new AuthError("LOGIN_REQUIRED", "Log in first");
    if (this.currentSession()) throw new AuthError("SESSION_OPEN", "A till session is already open");
    const sb = this.signed();
    const occurredAt = new Date(this.now).toISOString();
    const sessionId = uuidv7(this.now);
    const bundleVersion = sb?.version ?? "";
    const float = new Decimal(openingFloat);
    if (float.isNegative()) throw new Error("Opening float cannot be negative");
    this.o.store.commitSale((seq) => ({ eventId: uuidv7(this.now), payload: { sessionId, tillId: this.o.tillId, cashierId: this.cur!.id, openingFloat: float.toFixed(4), bundleVersion }, occurredAt }), occurredAt, "session.opened");
    const st: TillSessionState = { sessionId, cashierId: this.cur.id, openedAt: occurredAt, openingFloat: float.toFixed(4), bundleVersion };
    this.o.store.setMeta("current_session", JSON.stringify(st));
    void this.syncNow();
    return st;
  }

  /** Cash the drawer should hold, from this till's own events of the session. The server recomputes it from what it actually received. */
  expectedCash(): string {
    const s = this.currentSession();
    if (!s) throw new AuthError("SESSION_REQUIRED", "No open session");
    let exp = new Decimal(s.openingFloat);
    for (const e of this.o.store.listEvents(100000)) {
      const p = JSON.parse(e.payload) as { sessionId?: string; payments?: Array<{ method?: string; amount: string }>; total?: string; direction?: string; amount?: string };
      if (p.sessionId !== s.sessionId) continue;
      if (e.eventType === "sale.completed") { for (const x of p.payments ?? []) if (!x.method || x.method === "cash") exp = exp.plus(x.amount); }
      else if (e.eventType === "sale.refunded") exp = exp.minus(p.total!);
      else if (e.eventType === "session.cash_moved") exp = p.direction === "in" ? exp.plus(p.amount!) : exp.minus(p.amount!);
    }
    return exp.toFixed(4);
  }

  cashMove(direction: "in" | "out", amount: string, reason: string, approver?: { id: string; pin: string }) {
    const { session } = this.requireSession();
    if (!session) throw new AuthError("SESSION_REQUIRED", "Open a till session first");
    const a = new Decimal(amount);
    if (!a.gt(0)) throw new Error("Amount must be positive");
    let approvedBy: string | undefined;
    if (direction === "out" && this.o.requireLogin) {
      if (!approver) throw new AuthError("APPROVAL_REQUIRED", "A supervisor or manager PIN is required for cash out");
      approvedBy = this.checkPin(approver.id, approver.pin, "supervisor").id;
    }
    const occurredAt = new Date(this.now).toISOString();
    this.o.store.commitSale(() => ({ eventId: uuidv7(this.now), payload: { movementId: uuidv7(this.now), sessionId: session.sessionId, tillId: this.o.tillId, cashierId: this.cur?.id ?? this.o.cashierId, direction, amount: a.toFixed(4), reason, ...(approvedBy ? { approvedBy } : {}) }, occurredAt }), occurredAt, "session.cash_moved");
    void this.syncNow();
    return { expected: this.expectedCash() };
  }

  closeSession(counted: string) {
    const { session } = this.requireSession();
    if (!session) throw new AuthError("SESSION_REQUIRED", "No open session");
    const c = new Decimal(counted);
    if (c.isNegative()) throw new Error("Counted cash cannot be negative");
    const expected = this.expectedCash();
    const occurredAt = new Date(this.now).toISOString();
    this.o.store.commitSale(() => ({ eventId: uuidv7(this.now), payload: { sessionId: session.sessionId, tillId: this.o.tillId, cashierId: this.cur?.id ?? this.o.cashierId, counted: c.toFixed(4), expectedClaimed: expected }, occurredAt }), occurredAt, "session.closed");
    this.o.store.setMeta("current_session", "");
    this.cur = null;
    void this.syncNow();
    return { expected, counted: c.toFixed(4), variance: c.minus(expected).toFixed(4) };
  }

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
    const fiscalMs = this.fiscalConfirmedAt();
    const fi = windowStatus(fiscalMs, this.now, this.o.fiscalWindow ?? FISCAL_WINDOW);
    return {
      tillId: this.o.tillId,
      online: this.networkUp && this.lastError === null,
      lastError: this.lastError,
      pending: s.pendingCount(),
      ackedThroughSeq: Number(s.getMeta("acked_through") ?? 0),
      lastSyncAt: lastMs ? new Date(lastMs).toISOString() : null,
      operationalWindow: op,
      fiscalWindow: fi,
      canSell: canSell(this.now, lastMs, fiscalMs, { operational: this.o.operationalWindow, fiscal: this.o.fiscalWindow, fiscalRequired: this.o.fiscalRequired }),
      login: this.cur,
      session: this.currentSession(),
      requireLogin: this.o.requireLogin,
      credentialsValidUntil: this.signed()?.bundle.validUntil ?? null,
      catalogueSize: (s.db.prepare("SELECT COUNT(*) AS n FROM catalogue_item").get() as { n: number }).n,
    };
  }

  /** Last time the fiscal provider confirmed its own link to RRA, as reported by the store server (not the till's sync time). */
  private fiscalConfirmedAt(): number | null {
    const v = this.o.store.getMeta("fiscal_confirmed_at");
    return v ? Number(v) : null;
  }

  async sell(input: CartInput): Promise<{ seq: number; receiptNo: string; total: string; change: string; printed: boolean; receipt: ReceiptData }> {
    const lastMs = this.o.store.getMeta("last_sync_at");
    const block = canSell(this.now, lastMs ? Number(lastMs) : null, this.fiscalConfirmedAt(), { operational: this.o.operationalWindow, fiscal: this.o.fiscalWindow, fiscalRequired: this.o.fiscalRequired });
    if (block.blocked) throw new SaleBlockedError(block.reason);
    const cart = input.lines.map((l) => {
      const row = l.barcode ? this.lookup(l.barcode) : this.lookup(l.sku ?? "");
      const item: CatalogueItem = { productId: row.productId, sku: row.sku, name: row.name, unit: row.unit, taxCode: row.taxCode, taxRate: row.taxRate, unitPrice: row.unitPrice };
      return { item, quantity: dec(l.quantity) };
    });
    const { cashierId, session } = this.requireSession();
    const priced = priceSale(cart, RWF);
    const verified: PaymentIntentView[] = [];
    for (const id of input.intentIds ?? []) {
      const v = await this.paymentCall<PaymentIntentView>("GET", `/payments/${id}`);
      if (v.status !== "captured" || !v.reference) throw new PaymentNotCapturedError(id, v.status);
      verified.push(v);
    }
    const settled = verified.length === 0
      ? { payments: [settleCash(priced.total, input.tendered ?? "0", RWF)], change: "" }
      : settleSplit(priced.total, verified.map((v) => ({ method: v.method, amount: v.amount, intentId: v.intentId, reference: v.reference ?? "" })), input.tendered, RWF);
    const change = verified.length === 0 ? (settled.payments[0] as { change: string }).change : settled.change;
    const occurredAt = new Date(this.now).toISOString();
    const saleId = uuidv7(this.now);
    await this.ensureStock(saleId, priced.lines.map((l) => ({ productId: l.productId, sku: l.sku, name: l.name, unit: l.unit, quantity: l.quantity })));
    let payload!: SaleCompletedPayload;
    const seq = this.o.store.commitSale((seq) => {
      payload = {
        saleId, tillId: this.o.tillId, cashierId, ...(session ? { sessionId: session.sessionId, bundleVersion: session.bundleVersion } : {}), receiptNo: `${this.o.tillId.slice(-2).toUpperCase()}-${String(seq).padStart(6, "0")}`, currency: priced.currency,
        lines: priced.lines, taxSummary: priced.taxSummary, subtotal: priced.subtotal, taxTotal: priced.taxTotal, total: priced.total, payments: settled.payments,
      };
      return { eventId: uuidv7(this.now), payload, occurredAt };
    }, occurredAt);
    // The sale is durable from here. Printing is best-effort and can be repeated.
    const receipt = this.receiptFor(payload, occurredAt, seq);
    let printed = false;
    try {
      await printReceipt(this.o.printer, receipt);
      await this.o.printer.kickDrawer();
      printed = true;
    } catch {
      // printed stays false; the cashier can reprint from the sales list
    }
    void this.syncNow();
    return { seq, receiptNo: payload.receiptNo, total: payload.total, change, printed, receipt };
  }

  /**
   * Stock check before a sale is committed (ADR 012). Online: reserve at the store server, which refuses the last unit to the second till.
   * Server unreachable: conservative offline share = floor(on-hand at last sync / number of tills) per product, counting this till's unsynced sales.
   * Weighed goods use the same share to 3 decimals. Unknown stock (never synced) is refused.
   */
  private async ensureStock(saleId: string, lines: Array<{ productId: string; sku: string; name: string; unit: string; quantity: string }>) {
    const stocked = lines.filter((l) => this.o.store.isStocked(l.productId));
    if (stocked.length === 0) return;
    const merged = new Map<string, { productId: string; sku: string; name: string; unit: string; quantity: Decimal }>();
    for (const l of stocked) merged.set(l.productId, { ...l, quantity: (merged.get(l.productId)?.quantity ?? new Decimal(0)).plus(l.quantity) });
    if (this.networkUp) {
      try {
        const res = await this.o.fetchFn(`${this.o.apiBase}/sync/terminals/${this.o.tillId}/reservations`, {
          method: "POST",
          headers: { authorization: `Bearer ${this.o.deviceToken}`, "content-type": "application/json" },
          body: JSON.stringify({ saleId, lines: [...merged.values()].map((m) => ({ productId: m.productId, quantity: qtyString(m.quantity) })) }),
        });
        if (res.status === 409) {
          const body = (await res.json()) as { items: Array<{ productId: string; available: string; requested: string }> };
          throw new StockRefusedError("INSUFFICIENT_STOCK", body.items.map((i) => ({ sku: merged.get(i.productId)?.sku ?? "", name: merged.get(i.productId)?.name ?? i.productId, available: i.available, requested: i.requested })));
        }
        if (res.ok) return;
        // any other server answer: treat the store server as unavailable and fall through to the offline rule
      } catch (e) {
        if (e instanceof StockRefusedError) throw e;
      }
    }
    const tillCount = Math.max(1, Number(this.o.store.getMeta("till_count") ?? 1));
    const soldPending = new Map<string, Decimal>();
    for (const ev of this.o.store.pending(100000)) {
      if (ev.eventType !== "sale.completed") continue;
      for (const l of (JSON.parse(ev.payload) as SaleCompletedPayload).lines) soldPending.set(l.productId, (soldPending.get(l.productId) ?? new Decimal(0)).plus(l.quantity));
    }
    const refused: StockRefusedError["items"] = [];
    for (const m of merged.values()) {
      const est = this.o.store.stockEstimate(m.productId);
      const onHand = est === null ? new Decimal(0) : new Decimal(est);
      const share = onHand.div(tillCount).toDecimalPlaces(m.unit === "pc" ? 0 : 3, Decimal.ROUND_DOWN);
      const available = Decimal.max(0, share.minus(soldPending.get(m.productId) ?? 0));
      if (est === null || m.quantity.gt(available)) refused.push({ sku: m.sku, name: m.name, available: available.toFixed(6), requested: m.quantity.toFixed(6) });
    }
    if (refused.length) throw new StockRefusedError("OFFLINE_STOCK_LIMIT", refused);
  }

  async refund(input: RefundInput): Promise<{ seq: number; receiptNo: string; total: string; printed: boolean }> {
    const lastMs = this.o.store.getMeta("last_sync_at");
    const block = canSell(this.now, lastMs ? Number(lastMs) : null, this.fiscalConfirmedAt(), { operational: this.o.operationalWindow, fiscal: this.o.fiscalWindow, fiscalRequired: this.o.fiscalRequired });
    if (block.blocked) throw new SaleBlockedError(block.reason);
    const orig = this.o.store.getEvent(input.seq);
    if (!orig || orig.eventType !== "sale.completed") throw new NotFoundError(`No sale with seq ${input.seq} on this till`);
    const { cashierId, session } = this.requireSession();
    let approvedBy: string | undefined;
    if (this.o.requireLogin) {
      if (!input.approver) throw new AuthError("APPROVAL_REQUIRED", "A supervisor or manager PIN is required for a refund");
      approvedBy = this.checkPin(input.approver.id, input.approver.pin, "supervisor").id;
    }
    const sale = JSON.parse(orig.payload) as SaleCompletedPayload;
    const done = new Map<number, { quantity: Decimal; amount: Decimal }>();
    for (const e of this.o.store.eventsOfType("sale.refunded")) {
      const rp = JSON.parse(e.payload) as SaleRefundedPayload;
      if (rp.originalSaleId !== sale.saleId) continue;
      for (const l of rp.lines) {
        const cur = done.get(l.lineNo) ?? { quantity: new Decimal(0), amount: new Decimal(0) };
        done.set(l.lineNo, { quantity: cur.quantity.plus(l.quantity), amount: cur.amount.plus(l.lineTotal) });
      }
    }
    const priced = priceRefund(sale.lines, done, input.lines, RWF);
    const occurredAt = new Date(this.now).toISOString();
    let payload!: SaleRefundedPayload;
    const seq = this.o.store.commitSale((seq) => {
      payload = {
        refundId: uuidv7(this.now), originalSaleId: sale.saleId, originalReceiptNo: sale.receiptNo, tillId: this.o.tillId, cashierId, ...(session ? { sessionId: session.sessionId, bundleVersion: session.bundleVersion } : {}), ...(approvedBy ? { approvedBy } : {}),
        receiptNo: `${this.o.tillId.slice(-2).toUpperCase()}-${String(seq).padStart(6, "0")}`, currency: priced.currency,
        lines: priced.lines, taxSummary: priced.taxSummary, subtotal: priced.subtotal, taxTotal: priced.taxTotal, total: priced.total, payments: [{ method: "cash", amount: priced.total }],
      };
      return { eventId: uuidv7(this.now), payload, occurredAt };
    }, occurredAt, "sale.refunded");
    let printed = false;
    try {
      await printReceipt(this.o.printer, this.refundReceiptFor(payload, sale, occurredAt, seq));
      await this.o.printer.kickDrawer();
      printed = true;
    } catch { /* reprintable */ }
    void this.syncNow();
    return { seq, receiptNo: payload.receiptNo, total: payload.total, printed };
  }

  private refundReceiptFor(p: SaleRefundedPayload, sale: SaleCompletedPayload, occurredAt: string, seq: number): ReceiptData {
    const lines = p.lines.map((l, i) => {
      const o = sale.lines.find((x) => x.lineNo === l.lineNo)!;
      return { ...o, lineNo: i + 1, quantity: l.quantity, lineTotal: l.lineTotal };
    });
    return {
      storeName: this.o.storeName, receiptNo: p.receiptNo, tillId: p.tillId, cashierId: p.cashierId, dateTime: occurredAt.replace("T", " ").slice(0, 16), kind: "refund", originalReceiptNo: p.originalReceiptNo,
      sale: { currency: p.currency, lines, taxSummary: p.taxSummary, subtotal: p.subtotal, taxTotal: p.taxTotal, total: p.total },
      fiscal: this.fiscalBlock(seq),
    };
  }

  /** Acknowledged only when the provider's response is stored locally; otherwise the receipt says it is not fiscal. */
  private fiscalBlock(seq: number): ReceiptData["fiscal"] {
    const d = this.o.store.fiscalDoc(seq) as unknown as FiscalDocLines | null;
    return d ? { status: "acknowledged", lines: fiscalLines(d, true) } : { status: "pending" };
  }

  private receiptFor(p: SaleCompletedPayload, occurredAt: string, seq: number): ReceiptData {
    const cash = p.payments.find((x) => x.method === "cash") as { tendered: string; change: string } | undefined;
    const split = p.payments.some((x) => x.method !== "cash");
    return {
      storeName: this.o.storeName, receiptNo: p.receiptNo, tillId: p.tillId, cashierId: p.cashierId, dateTime: occurredAt.replace("T", " ").slice(0, 16),
      sale: { currency: p.currency, lines: p.lines, taxSummary: p.taxSummary, subtotal: p.subtotal, taxTotal: p.taxTotal, total: p.total },
      tendered: cash?.tendered ?? p.total, change: cash?.change ?? "0.0000",
      ...(split ? { tenders: p.payments.map((x) => ({ label: TENDER_LABEL[x.method] ?? x.method, amount: x.amount })) } : {}),
      fiscal: this.fiscalBlock(seq),
    };
  }

  async reprint(seq: number): Promise<void> {
    const ev = this.o.store.getEvent(seq);
    if (!ev) throw new NotFoundError(`No sale with seq ${seq}`);
    if (ev.eventType === "sale.refunded") {
      const rp = JSON.parse(ev.payload) as SaleRefundedPayload;
      const origSale = this.o.store.eventsOfType("sale.completed").map((e) => JSON.parse(e.payload) as SaleCompletedPayload).find((x) => x.saleId === rp.originalSaleId);
      if (!origSale) throw new NotFoundError("Original sale not on this till");
      await printReceipt(this.o.printer, this.refundReceiptFor(rp, origSale, ev.occurredAt, seq));
      return;
    }
    await printReceipt(this.o.printer, this.receiptFor(JSON.parse(ev.payload), ev.occurredAt, seq));
  }

  recentSales() {
    return this.o.store.listEvents(200).filter((e) => e.eventType === "sale.completed" || e.eventType === "sale.refunded").slice(0, 20).map((e) => {
      const p = JSON.parse(e.payload) as SaleCompletedPayload | SaleRefundedPayload;
      return { seq: e.seq, kind: e.eventType === "sale.refunded" ? "refund" : "sale", receiptNo: p.receiptNo, total: p.total, occurredAt: e.occurredAt, lines: p.lines.length, fiscal: this.o.store.fiscalDoc(e.seq) ? "acknowledged" : "pending", fiscalReceiptNo: (this.o.store.fiscalDoc(e.seq) as { fiscalReceiptNo?: number } | null)?.fiscalReceiptNo ?? null };
    });
  }

  /** Lines of a local sale with how much of each can still be refunded (drives the refund screen). */
  refundable(seq: number) {
    const orig = this.o.store.getEvent(seq);
    if (!orig || orig.eventType !== "sale.completed") throw new NotFoundError(`No sale with seq ${seq} on this till`);
    const sale = JSON.parse(orig.payload) as SaleCompletedPayload;
    const done = new Map<number, Decimal>();
    for (const e of this.o.store.eventsOfType("sale.refunded")) {
      const rp = JSON.parse(e.payload) as SaleRefundedPayload;
      if (rp.originalSaleId !== sale.saleId) continue;
      for (const l of rp.lines) done.set(l.lineNo, (done.get(l.lineNo) ?? new Decimal(0)).plus(l.quantity));
    }
    return { seq, receiptNo: sale.receiptNo, lines: sale.lines.map((l) => ({ lineNo: l.lineNo, name: l.name, unit: l.unit, sold: l.quantity, remaining: new Decimal(l.quantity).minus(done.get(l.lineNo) ?? 0).toFixed(6), unitPrice: l.unitPrice })) };
  }

  // ---------- syncing ----------
  /**
   * Serialised and coalescing: at most one run in flight plus one queued. A caller arriving mid-run gets a fresh run after it
   * (so a network change made after the in-flight run started is always honoured). Never throws; failures are recorded and retried later.
   */
  private queued: Promise<unknown> | null = null;
  syncNow(): Promise<unknown> {
    if (!this.syncing) {
      this.syncing = this.runSync().finally(() => { this.syncing = null; });
      return this.syncing;
    }
    if (!this.queued) {
      this.queued = this.syncing.then(() => { this.queued = null; return this.syncNow(); });
    }
    return this.queued;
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
          eventType: e.eventType as TillEvent["eventType"], eventId: e.eventId, idempotencyKey: idempotencyKey(this.o.tillId, e.seq), seq: e.seq, occurredAt: e.occurredAt, payload: JSON.parse(e.payload),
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
      // After our sales are acknowledged, take a fresh stock snapshot: the basis of the offline share (ADR 012).
      const snap = await this.http<StockSnapshot>("/stock");
      s.replaceStockEstimate(snap.items, snap.tillCount);
      // Fiscal documents the provider has acknowledged for our sales, and the provider's last confirmed RRA contact (drives the fiscal window).
      const fcur = Number(s.getMeta("fiscal_cursor") ?? 0);
      const fis = await this.http<{ provider: { reachable: boolean; lastRraContactAt: string | null }; documents: Array<{ cursor: number; terminalSeq: number }> }>(`/fiscal?after=${fcur}`);
      if (fis.documents.length) {
        s.saveFiscalDocs(fis.documents);
        s.setMeta("fiscal_cursor", String(Math.max(...fis.documents.map((d) => d.cursor))));
      }
      if (fis.provider.lastRraContactAt) {
        const t = Date.parse(fis.provider.lastRraContactAt);
        if (t > Number(s.getMeta("fiscal_confirmed_at") ?? 0)) s.setMeta("fiscal_confirmed_at", String(t));
      }
      // Credential bundle for offline logins. The signing key is pinned on first contact (TOFU); a different key later is refused.
      const cb = await this.http<SignedBundle>("/credentials");
      const pinned = s.getMeta("credential_pubkey");
      if (!pinned) s.setMeta("credential_pubkey", cb.publicKey);
      if (verifyBundle(cb, s.getMeta("credential_pubkey")!)) s.setMeta("credential_bundle", JSON.stringify(cb));
      else throw new Error("credential bundle failed verification against the pinned key");
      s.setMeta("last_sync_at", String(this.now)); // a full round trip succeeded: refresh the operational window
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
