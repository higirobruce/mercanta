# ADR 003: POS offline storage
Status: Accepted for Slice 1, with caveats. A first benchmark ran on a cloud VM (see `docs/architecture/benchmarks/pos-storage.md`): latency does not discriminate between options and the VM's fsync cost is unrealistically low. SQLite-WASM was not measured. Re-measure on target till hardware (including a real power-pull test) before release.

Slice 1 implementation note: the till runs as a Node till-agent using `node:sqlite` serving the React UI on localhost, not yet inside the Tauri shell (ADR 011). The `LocalStore` schema is the same one the Tauri build will host natively.
## Context
A till must keep days of sales, a catalogue of tens of thousands of SKUs and an outbox, survive power loss and never lose a committed sale. Brief asks for IndexedDB vs SQLite-WASM (OPFS).
## Options
A. Native SQLite (rusqlite or `tauri-plugin-sql`) inside the Tauri 2 shell, WAL mode, `synchronous=FULL` for sale commits.
B. Browser IndexedDB.
C. Browser SQLite-WASM on OPFS.
## Assessment (reasoned, unmeasured)
- A: file on disk outside browser quota/eviction control, mature crash safety (WAL + fsync), real SQL for outbox and queries, fastest. Requires the native shell (ADR 011).
- B: asynchronous transactions are durable per browser but subject to storage quota and eviction unless persistent storage is granted; weak ad-hoc querying; browser/OS crash behaviour varies.
- C: SQL and good speed, but OPFS sync access handles need a Worker, cross-origin isolation for some builds, and durability on power loss is browser-dependent.
## Decision
A for the product. B and C are kept only as a fallback for a future browser/PWA till, behind a `LocalStore` interface (`append sale event`, `outbox`, `catalogue lookup`), so the choice is replaceable. Whatever the engine: sales are append-only events with a ULID/UUIDv7 id and idempotency key `(terminalId, localSeq)`; sync is resumable via a server-acknowledged cursor; stock is never stored on the till as truth, only as a cached estimate.
## Benchmark plan (partly done; remainder before release)
Measure on target Windows hardware: p95 barcode lookup in a 50,000-SKU catalogue, sale commit latency with `synchronous=FULL`, outbox drain throughput, kill -9 / power-pull recovery test (10,000 iterations, zero lost committed sales), database size after 30 days of sales. Repeat B and C in Chromium/WebView2 for the record. Put results in `docs/architecture/benchmarks/pos-storage.md`.
## Revisit when
A browser-only till becomes a requirement, or benchmarks fail the 100 ms scan target.
