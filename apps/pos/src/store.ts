import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import type { CatalogueDelta } from "@mercanta/contracts";

/**
 * Till-local durable store (ADR 003). Slice 1 runs it inside a Node till-agent using SQLite;
 * the Tauri shell will host the same schema natively. WAL + synchronous=FULL: a committed sale survives power loss.
 * Sales are append-only events; the outbox tracks delivery only.
 */
// Vite/Vitest strip the "node:" prefix from static imports of node:sqlite, so load it through require.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface StoredEvent { seq: number; eventId: string; eventType: string; payload: string; occurredAt: string }
export interface CatalogueRow { productId: string; sku: string; name: string; unit: string; taxCode: string; taxRate: string; unitPrice: string; isStocked: boolean }

export class LocalStore {
  readonly db: DatabaseSyncType;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS catalogue_item (product_id TEXT PRIMARY KEY, sku TEXT NOT NULL, name TEXT NOT NULL, unit TEXT NOT NULL, tax_code TEXT NOT NULL, tax_rate TEXT NOT NULL, unit_price TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS barcode (code TEXT PRIMARY KEY, product_id TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS barcode_product ON barcode(product_id);
      CREATE TABLE IF NOT EXISTS sale_event (seq INTEGER PRIMARY KEY, event_id TEXT NOT NULL UNIQUE, payload TEXT NOT NULL, occurred_at TEXT NOT NULL, committed_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY REFERENCES sale_event(seq), state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT);
      CREATE TABLE IF NOT EXISTS stock_estimate (product_id TEXT PRIMARY KEY, on_hand TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS sale_event_no_update BEFORE UPDATE ON sale_event BEGIN SELECT RAISE(ABORT, 'sale_event is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS sale_event_no_delete BEFORE DELETE ON sale_event BEGIN SELECT RAISE(ABORT, 'sale_event is append-only'); END;
    `);
    this.db.exec("CREATE TABLE IF NOT EXISTS fiscal_doc (seq INTEGER PRIMARY KEY, cursor INTEGER NOT NULL, doc TEXT NOT NULL)");
    this.db.exec("CREATE TABLE IF NOT EXISTS login_lock (cashier_id TEXT PRIMARY KEY, failures INTEGER NOT NULL, locked_until INTEGER)");
    // v2 (Slice 2): event type column and stocked flag. Migrations are idempotent so older dev databases upgrade in place.
    const cols = (t: string) => (this.db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    if (!cols("sale_event").includes("event_type")) this.db.exec("ALTER TABLE sale_event ADD COLUMN event_type TEXT NOT NULL DEFAULT 'sale.completed'");
    if (!cols("catalogue_item").includes("is_stocked")) this.db.exec("ALTER TABLE catalogue_item ADD COLUMN is_stocked INTEGER NOT NULL DEFAULT 1");
  }
  close() { this.db.close(); }

  getMeta(key: string): string | null {
    const r = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
    return r?.value ?? null;
  }
  setMeta(key: string, value: string) {
    this.db.prepare("INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
  }

  applyCatalogue(delta: CatalogueDelta) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const up = this.db.prepare("INSERT INTO catalogue_item(product_id,sku,name,unit,tax_code,tax_rate,unit_price,is_stocked) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(product_id) DO UPDATE SET sku=excluded.sku,name=excluded.name,unit=excluded.unit,tax_code=excluded.tax_code,tax_rate=excluded.tax_rate,unit_price=excluded.unit_price,is_stocked=excluded.is_stocked");
      const bc = this.db.prepare("INSERT INTO barcode(code,product_id) VALUES(?,?) ON CONFLICT(code) DO UPDATE SET product_id=excluded.product_id");
      for (const p of delta.products) {
        up.run(p.productId, p.sku, p.name, p.unit, p.taxCode, p.taxRate, p.unitPrice, p.isStocked ? 1 : 0);
        for (const c of p.barcodes) bc.run(c, p.productId);
      }
      this.setMeta("catalogue_cursor", delta.cursor);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  findByBarcode(code: string): CatalogueRow | null {
    const r = this.db.prepare("SELECT c.* FROM barcode b JOIN catalogue_item c ON c.product_id=b.product_id WHERE b.code=?").get(code) as Record<string, string | number> | undefined;
    return r ? this.row(r) : null;
  }
  findBySku(sku: string): CatalogueRow | null {
    const r = this.db.prepare("SELECT * FROM catalogue_item WHERE sku=?").get(sku) as Record<string, string | number> | undefined;
    return r ? this.row(r) : null;
  }
  isStocked(productId: string): boolean {
    const r = this.db.prepare("SELECT is_stocked FROM catalogue_item WHERE product_id=?").get(productId) as { is_stocked: number } | undefined;
    return r ? r.is_stocked === 1 : true;
  }
  search(q: string, limit = 20): CatalogueRow[] {
    const like = `%${q.replace(/[%_]/g, "")}%`;
    return (this.db.prepare("SELECT * FROM catalogue_item WHERE name LIKE ? OR sku LIKE ? ORDER BY name LIMIT ?").all(like, like, limit) as Record<string, string | number>[]).map((r) => this.row(r));
  }
  private row(r: Record<string, string | number>): CatalogueRow {
    return { productId: String(r.product_id), sku: String(r.sku), name: String(r.name), unit: String(r.unit), taxCode: String(r.tax_code), taxRate: String(r.tax_rate), unitPrice: String(r.unit_price), isStocked: Number(r.is_stocked ?? 1) === 1 };
  }

  /**
   * Atomically appends a sale event and its outbox row. `build` receives the next seq so the
   * event payload and key can embed it. Either both rows exist after a crash, or neither.
   */
  commitSale(build: (seq: number) => { eventId: string; payload: unknown; occurredAt: string }, nowIso: string, eventType = "sale.completed"): number {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const { m } = this.db.prepare("SELECT COALESCE(MAX(seq),0) AS m FROM sale_event").get() as { m: number };
      const seq = m + 1;
      const ev = build(seq);
      this.db.prepare("INSERT INTO sale_event(seq,event_id,payload,occurred_at,committed_at,event_type) VALUES(?,?,?,?,?,?)").run(seq, ev.eventId, JSON.stringify(ev.payload), ev.occurredAt, nowIso, eventType);
      this.db.prepare("INSERT INTO outbox(seq,state) VALUES(?, 'pending')").run(seq);
      this.db.exec("COMMIT");
      return seq;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private ev(r: Record<string, string | number>): StoredEvent {
    return { seq: Number(r.seq), eventId: String(r.event_id), eventType: String(r.event_type ?? "sale.completed"), payload: String(r.payload), occurredAt: String(r.occurred_at) };
  }
  getEvent(seq: number): StoredEvent | null {
    const r = this.db.prepare("SELECT * FROM sale_event WHERE seq=?").get(seq) as Record<string, string | number> | undefined;
    return r ? this.ev(r) : null;
  }
  listEvents(limit = 50): StoredEvent[] {
    return (this.db.prepare("SELECT * FROM sale_event ORDER BY seq DESC LIMIT ?").all(limit) as Record<string, string | number>[]).map((r) => this.ev(r));
  }
  eventsOfType(type: string): StoredEvent[] {
    return (this.db.prepare("SELECT * FROM sale_event WHERE event_type=? ORDER BY seq").all(type) as Record<string, string | number>[]).map((r) => this.ev(r));
  }
  pending(limit: number): StoredEvent[] {
    return (this.db.prepare("SELECT e.* FROM outbox o JOIN sale_event e ON e.seq=o.seq WHERE o.state='pending' ORDER BY o.seq LIMIT ?").all(limit) as Record<string, string | number>[]).map((r) => this.ev(r));
  }

  replaceStockEstimate(items: Array<{ productId: string; onHand: string }>, tillCount: number) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec("DELETE FROM stock_estimate");
      const ins = this.db.prepare("INSERT INTO stock_estimate(product_id,on_hand) VALUES(?,?)");
      for (const i of items) ins.run(i.productId, i.onHand);
      this.setMeta("till_count", String(tillCount));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  stockEstimate(productId: string): string | null {
    const r = this.db.prepare("SELECT on_hand FROM stock_estimate WHERE product_id=?").get(productId) as { on_hand: string } | undefined;
    return r?.on_hand ?? null;
  }
  /** Provider-acknowledged fiscal documents received from the store server, keyed by the till's event seq. */
  saveFiscalDocs(docs: Array<{ terminalSeq: number; cursor: number }>) {
    const ins = this.db.prepare("INSERT OR IGNORE INTO fiscal_doc(seq,cursor,doc) VALUES(?,?,?)");
    for (const d of docs) ins.run(d.terminalSeq, d.cursor, JSON.stringify(d));
  }
  fiscalDoc(seq: number): Record<string, unknown> | null {
    const r = this.db.prepare("SELECT doc FROM fiscal_doc WHERE seq=?").get(seq) as { doc: string } | undefined;
    return r ? (JSON.parse(r.doc) as Record<string, unknown>) : null;
  }
  getLock(cashierId: string): { failures: number; lockedUntilMs: number | null } {
    const r = this.db.prepare("SELECT failures, locked_until FROM login_lock WHERE cashier_id=?").get(cashierId) as { failures: number; locked_until: number | null } | undefined;
    return { failures: r?.failures ?? 0, lockedUntilMs: r?.locked_until ?? null };
  }
  setLock(cashierId: string, s: { failures: number; lockedUntilMs: number | null }) {
    this.db.prepare("INSERT INTO login_lock(cashier_id,failures,locked_until) VALUES(?,?,?) ON CONFLICT(cashier_id) DO UPDATE SET failures=excluded.failures, locked_until=excluded.locked_until").run(cashierId, s.failures, s.lockedUntilMs);
  }
  pendingCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE state='pending'").get() as { n: number }).n;
  }
  markAckedThrough(seq: number) {
    this.db.prepare("UPDATE outbox SET state='acked' WHERE seq<=? AND state='pending'").run(seq);
  }
  noteAttempt(seqs: number[], error: string | null) {
    const st = this.db.prepare("UPDATE outbox SET attempts=attempts+1, last_error=? WHERE seq=?");
    for (const s of seqs) st.run(error, s);
  }
}
