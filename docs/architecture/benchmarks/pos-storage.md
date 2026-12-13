# POS storage benchmark (ADR 003), run 2026-12-13

Scripts: `tools/bench/storage-sqlite.mjs`, `tools/bench/storage-idb.mjs`. Environment: cloud VM (4 vCPU, virtual disk on ext4), Node 22 `node:sqlite`, headless Chromium 1243. **This is not the target till hardware.**

Workload: 50,000-SKU catalogue with barcode index; random barcode lookups; sale commits (sale event + outbox row, ~12 lines) with full durability.

| Engine | Lookup p50 / p95 / p99 (ms) | Sale commit p50 / p95 / p99 (ms) | Notes |
|---|---|---|---|
| SQLite (node:sqlite, WAL, `synchronous=FULL`) | 0.010 / 0.012 / 0.042 | 0.058 / 0.091 / 0.178 | 20,000 lookups, 2,000 commits |
| IndexedDB (Chromium, `durability: strict`) | 0.2 / 0.3 / 0.3 | 0.3 / 0.5 / 0.6 | 5,000 lookups, 500 commits; `navigator.storage.persisted()` = false; quota ~10 GB here (browser/disk dependent) |
| SQLite-WASM on OPFS | not measured | not measured | needs a Worker + separate package; not run |

## What this does and does not show
- Both engines are far below the 100 ms scan-to-display target for lookups on this VM.
- **The commit numbers are not trustworthy as an fsync cost.** Sub-millisecond `synchronous=FULL` commits mean this virtual disk acknowledges flushes almost instantly. On a real till SSD/HDD, expect much higher commit latency; re-run on the target hardware before relying on them.
- Crash safety was tested with repeated `kill -9` of a committing process (`apps/pos/src/crash.test.ts`): no committed sale lost, no sale without its outbox row. SIGKILL does not simulate power loss (the OS page cache survives it). A real power-pull test on target hardware is still required.
- Not measured: storage eviction under pressure, database growth over 30 days, WebView2 behaviour.

## Consequence for ADR 003
Latency does not discriminate between the options. The decision rests on durability control and eviction risk (IndexedDB reported `persisted: false`, i.e. evictable unless the app obtains persistent storage), SQL for the outbox and queries, and access to the same file from native code. SQLite stays the choice; the benchmark must be repeated on target hardware.
