// IndexedDB benchmark in headless Chromium for ADR 003 (same workload, relaxed durability off = default 'default').
import { chromium } from "playwright";
import { createServer } from "node:http";
const srv = createServer((_, r) => { r.setHeader("content-type", "text/html"); r.end("<html></html>"); });
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium", args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${srv.address().port}/`);
const res = await page.evaluate(async () => {
  const pct = (a, p) => a.slice().sort((x, y) => x - y)[Math.floor(a.length * p)];
  const open = indexedDB.open("bench", 1);
  open.onupgradeneeded = () => { const d = open.result; d.createObjectStore("barcode"); d.createObjectStore("ev", { keyPath: "seq" }); };
  const db = await new Promise((r) => (open.onsuccess = () => r(open.result)));
  const tx = (stores, mode, fn) => new Promise((res, rej) => { const t = db.transaction(stores, mode, { durability: "strict" }); const out = fn(t); t.oncomplete = () => res(out); t.onerror = () => rej(t.error); });
  await tx(["barcode"], "readwrite", (t) => { const s = t.objectStore("barcode"); for (let i = 0; i < 50000; i++) s.put({ id: `id${i}`, sku: `SKU${i}`, name: `Product ${i}`, price: "1500.0000" }, String(2990000000000 + i)); });
  const get = (code) => new Promise((r) => { const q = db.transaction("barcode").objectStore("barcode").get(code); q.onsuccess = () => r(q.result); });
  const lat = [];
  for (let i = 0; i < 5000; i++) { const t = performance.now(); await get(String(2990000000000 + Math.floor(Math.random() * 50000))); lat.push(performance.now() - t); }
  const payload = JSON.stringify({ lines: Array.from({ length: 12 }, (_, k) => ({ k, name: "Product", price: "1500.0000" })) });
  const commit = [];
  for (let i = 1; i <= 500; i++) { const t = performance.now(); await tx(["ev"], "readwrite", (tr) => tr.objectStore("ev").put({ seq: i, payload })); commit.push(performance.now() - t); }
  const est = await navigator.storage.estimate();
  const persisted = await navigator.storage.persisted();
  return { engine: "IndexedDB (Chromium, strict durability)", lookupMs: { p50: pct(lat, .5), p95: pct(lat, .95), p99: pct(lat, .99) }, saleCommitMs: { p50: pct(commit, .5), p95: pct(commit, .95), p99: pct(commit, .99) }, quota: est.quota, persisted };
});
console.log(JSON.stringify(res, null, 2));
await browser.close();
srv.close();
