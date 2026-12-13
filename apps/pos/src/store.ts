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

export interface StoredEvent { seq: number; eventId: string; payload: string; occurredAt: string }
export interface CatalogueRow { productId: string; sku: string; name: string; unit: string; taxCode: string; taxRate: string; unitPrice: string }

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
      CREATE TRIGGER IF NOT EXISTS sale_event_no_update BEFORE UPDATE ON sale_event BEGIN SELECT RAISE(ABORT, 'sale_event is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS sale_event_no_delete BEFORE DELETE ON sale_event BEGIN SELECT RAISE(ABORT, 'sale_event is append-only'); END;
    `);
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
      const up = this.db.prepare("INSERT INTO catalogue_item(product_id,sku,name,unit,tax_code,tax_rate,unit_price) VALUES(?,?,?,?,?,?,?) ON CONFLICT(product_id) DO UPDATE SET sku=excluded.sku,name=excluded.name,unit=excluded.unit,tax_code=excluded.tax_code,tax_rate=excluded.tax_rate,unit_price=excluded.unit_price");
      const bc = this.db.prepare("INSERT INTO barcode(code,product_id) VALUES(?,?) ON CONFLICT(code) DO UPDATE SET product_id=excluded.product_id");
      for (const p of delta.products) {
        up.run(p.productId, p.sku, p.name, p.unit, p.taxCode, p.taxRate, p.unitPrice);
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
    const r = this.db.prepare("SELECT c.* FROM barcode b JOIN catalogue_item c ON c.product_id=b.product_id WHERE b.code=?").get(code) as Record<string, string> | undefined;
    return r ? this.row(r) : null;
  }
  findBySku(sku: string): CatalogueRow | null {
    const r = this.db.prepare("SELECT * FROM catalogue_item WHERE sku=?").get(sku) as Record<string, string> | undefined;
    return r ? this.row(r) : null;
  }
  search(q: string, limit = 20): CatalogueRow[] {
    const like = `%${q.replace(/[%_]/g, "")}%`;
    return (this.db.prepare("SELECT * FROM catalogue_item WHERE name LIKE ? OR sku LIKE ? ORDER BY name LIMIT ?").all(like, like, limit) as Record<string, string>[]).map((r) => this.row(r));
  }
  private row(r: Record<string, string>): CatalogueRow {
    return { productId: r.product_id!, sku: r.sku!, name: r.name!, unit: r.unit!, taxCode: r.tax_code!, taxRate: r.tax_rate!, unitPrice: r.unit_price! };
  }

  /**
   * Atomically appends a sale event and its outbox row. `build` receives the next seq so the
   * event payload and key can embed it. Either both rows exist after a crash, or neither.
   */
  commitSale(build: (seq: number) => { eventId: string; payload: unknown; occurredAt: string }, nowIso: string): number {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const { m } = this.db.prepare("SELECT COALESCE(MAX(seq),0) AS m FROM sale_event").get() as { m: number };
      const seq = m + 1;
      const ev = build(seq);
      this.db.prepare("INSERT INTO sale_event(seq,event_id,payload,occurred_at,committed_at) VALUES(?,?,?,?,?)").run(seq, ev.eventId, JSON.stringify(ev.payload), ev.occurredAt, nowIso);
      this.db.prepare("INSERT INTO outbox(seq,state) VALUES(?, 'pending')").run(seq);
      this.db.exec("COMMIT");
      return seq;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  getEvent(seq: number): StoredEvent | null {
    const r = this.db.prepare("SELECT * FROM sale_event WHERE seq=?").get(seq) as Record<string, string | number> | undefined;
    return r ? { seq: Number(r.seq), eventId: String(r.event_id), payload: String(r.payload), occurredAt: String(r.occurred_at) } : null;
  }
  listEvents(limit = 50): StoredEvent[] {
    return (this.db.prepare("SELECT * FROM sale_event ORDER BY seq DESC LIMIT ?").all(limit) as Record<string, string | number>[]).map((r) => ({ seq: Number(r.seq), eventId: String(r.event_id), payload: String(r.payload), occurredAt: String(r.occurred_at) }));
  }
  pending(limit: number): StoredEvent[] {
    return (this.db.prepare("SELECT e.* FROM outbox o JOIN sale_event e ON e.seq=o.seq WHERE o.state='pending' ORDER BY o.seq LIMIT ?").all(limit) as Record<string, string | number>[]).map((r) => ({ seq: Number(r.seq), eventId: String(r.event_id), payload: String(r.payload), occurredAt: String(r.occurred_at) }));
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
