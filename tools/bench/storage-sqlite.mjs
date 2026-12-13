// Native SQLite (node:sqlite) benchmark for ADR 003: 50,000-SKU catalogue lookups and sale commits with synchronous=FULL.
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const db = new DatabaseSync(join(mkdtempSync(join(tmpdir(), "bench-")), "b.sqlite"));
db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
db.exec("CREATE TABLE item(id TEXT PRIMARY KEY, sku TEXT, name TEXT, price TEXT); CREATE TABLE barcode(code TEXT PRIMARY KEY, id TEXT); CREATE TABLE ev(seq INTEGER PRIMARY KEY, payload TEXT); CREATE TABLE ob(seq INTEGER PRIMARY KEY, state TEXT);");
db.exec("BEGIN");
const ins = db.prepare("INSERT INTO item VALUES(?,?,?,?)"), bc = db.prepare("INSERT INTO barcode VALUES(?,?)");
for (let i = 0; i < 50000; i++) { ins.run(`id${i}`, `SKU${i}`, `Product ${i}`, "1500.0000"); bc.run(String(2990000000000 + i), `id${i}`); }
db.exec("COMMIT");
const pct = (a, p) => a.slice().sort((x, y) => x - y)[Math.floor(a.length * p)];
const look = db.prepare("SELECT i.* FROM barcode b JOIN item i ON i.id=b.id WHERE b.code=?");
const lat = [];
for (let i = 0; i < 20000; i++) { const t = performance.now(); look.get(String(2990000000000 + Math.floor(Math.random() * 50000))); lat.push(performance.now() - t); }
const payload = JSON.stringify({ lines: Array.from({ length: 12 }, (_, k) => ({ k, name: "Product", price: "1500.0000" })) });
const commit = [];
for (let i = 1; i <= 2000; i++) {
  const t = performance.now();
  db.exec("BEGIN IMMEDIATE"); db.prepare("INSERT INTO ev VALUES(?,?)").run(i, payload); db.prepare("INSERT INTO ob VALUES(?, 'pending')").run(i); db.exec("COMMIT");
  commit.push(performance.now() - t);
}
console.log(JSON.stringify({ engine: "node:sqlite WAL synchronous=FULL", catalogue: 50000, lookupMs: { p50: pct(lat, .5), p95: pct(lat, .95), p99: pct(lat, .99) }, saleCommitMs: { p50: pct(commit, .5), p95: pct(commit, .95), p99: pct(commit, .99) } }, null, 2));
