# Technical blueprint

## 0. Summary
Monorepo (pnpm + Turborepo). Store server (Docker Compose: PostgreSQL, Redis, API, back office, Keycloak, VSDC sidecar later) on the store LAN; Windows tills (Tauri 2 + React + native SQLite) sync to the API. Business consequences of a sale happen in one PostgreSQL transaction (sale, stock movements, journal entry, fiscal-document row, outbox event); everything slower runs from the outbox through BullMQ.

## 1. Repository layout
```
apps/
  api/            NestJS modular monolith (+ prisma/)
  backoffice/     Next.js + shadcn/ui
  pos/            React UI + src-tauri (Rust: SQLite, hardware bridge, sync timers)
  kitchen/        station display (later)
packages/
  domain/         pure TS: money, quantity, units, pricing, tax, ledger postings, costing, recipes, state machines (no framework imports)
  contracts/      OpenAPI-generated types, event schemas (zod)
  hardware/       device interfaces + simulators (printer, scanner, drawer, scale, display)
  fiscal/         FiscalProvider interface, mock, (vsdc later)
  payments/       PaymentProvider interface, simulators
  ui/             shared shadcn components, i18n catalogues (en, rw, fr)
  config/         eslint, tsconfig, license verification
tools/            seed, backup-restore drill, benchmarks
docker/           compose files, Keycloak realm export
docs/
```
Dependency rule (lint-enforced): `domain` imports nothing from other packages; apps depend on packages, never the reverse.

## 2. Runtime architecture
- **API**: NestJS modules per domain (catalog, inventory, sales, purchasing, payments, fiscal, finance, production, platform, sync). Modules talk through application services and domain events, not each other's tables.
- **Posting pipeline** (§4.1 of concept): `SaleAccepted` handler runs in the same transaction: write sale, derive stock movements (including backflush from recipes with modifiers), compute cost, post journal entries via `packages/domain` rules, insert fiscal document (pending), insert outbox rows.
- **Workers** (BullMQ): fiscal submission with exponential backoff and a dead-letter state surfaced in the UI, payment reconciliation, projection refresh, expiry alerts, export, backup trigger, retention jobs.
- **Auth**: Keycloak for back office; device tokens (till certificate, rotated) for tills; cashier credential bundles per ADR 004.
- **Observability**: structured logs (pino) with correlation ids, health endpoints, metrics (Prometheus format), a "support bundle" exporter that excludes personal data.

## 3. Offline and sync design
- Till writes `sale_event` rows (append-only, UUIDv7 id, `seq` per till, idempotency key `tillId:seq`) in one SQLite transaction with the outbox row, `synchronous=FULL`, then prints.
- Sync worker (in Rust, survives UI reloads) drains the outbox in order, batches of <= 200, each batch at-least-once; server deduplicates through `inbox_dedup`/unique keys; response gives `ackedThroughSeq`; till marks acked and resumes from the cursor after any failure. Out-of-order arrival is tolerated: server processes by `seq` per till but events are independent.
- Downstream: catalogue/prices/credential bundle are pulled as deltas by cursor, atomically applied.
- Clocks: till timestamps are advisory; the server records `received_at`; large skew is flagged. Sequence numbers, not clocks, order a till's events.
- Stock: ADR 012. Conflicts become `sync_conflict` rows and visible exceptions.
- Failure suite (mandatory, run in CI with a fault-injecting proxy): disconnect mid-batch, API down, restart with unsynced sales, duplicate batch, reordered batches, expired credential bundle, server recovery, and the last-unit race.

## 4. Fiscal and payments boundaries
`FiscalProvider { initialise(), submitSale(doc), submitRefund(doc, original), status(ref), reconcile(since), windowState() }`; mock provider ships first and can simulate latency, rejection and the 24 h window. `PaymentProvider { initiate, status, handleCallback, cancel, reconcile }` with MTN/Airtel/card simulators; real adapters need provider onboarding (out of scope). A sale and its fiscal document and its payments have independent state machines (state machines in `packages/domain/state`).

## 5. Domain invariants and state machines
As concept §8, implemented as pure state-transition functions with exhaustive tests: sale, payment intent, fiscal document, purchase order, goods receipt, production order, stock transfer, till session. Invariants are enforced twice: in domain code and, for ledger/balance rules, in the database (schema spec §3).

## 6. Testing strategy
- Unit + property tests (Vitest): decimals/rounding, unit conversion, tax split per category, FEFO, recipe roll-up, posting rules balance, state machines.
- API integration (Vitest + Testcontainers PostgreSQL/Redis): idempotent sync, last-unit race, posting balance for every type, reporting views, export manifest.
- Till: unit tests for LocalStore with real SQLite; crash-safety test (child process killed during commit, repeated).
- E2E (Playwright): offline checkout in the till UI against the simulators; admin shows sale and movement.
- Hardware contract tests run against each simulator; receipt golden files.
- Backup/restore drill script in `tools/` and CI nightly.
- CI gates: lint, typecheck, tests, migration check (fresh DB + upgrade path), OpenAPI diff, licence-flag test, exporter-registered-for-every-table test.

## 7. Deployment
Docker Compose for dev and the on-prem install: `postgres`, `redis` (AOF), `api`, `backoffice`, `keycloak`, optional `vsdc`. Tills install an MSI/Tauri bundle with WebView2. Nightly encrypted `pg_dump` + WAL archiving to a local disk and an optional second target; restore drill documented. Upgrades: versioned migrations run by the API on start with a pre-migration backup; tills refuse to sync if API contract version is incompatible and show an update prompt.

## 8. Risks (ordered)
1. Fiscal: certification access, 24 h window, no-receipt-without-VSDC rule (ADR 007, 012).
2. Offline stock correctness vs the no-short-stock fiscal rule.
3. Tauri hardware plugin coverage on real devices.
4. Local store durability on cheap hardware (benchmark in Slice 0).
5. Rust skill requirement.

## 9. Slice plan (risk-ordered; scope per FRD §2)
- **Slice 0 Foundation**: monorepo, `packages/domain` with money/units/tax, Compose, Prisma baseline, CI, seed infrastructure, ADR 003 benchmark.
- **Slice 1 Offline cash sale end to end**: minimal catalogue, till (scan, cart, cash), SQLite store, printer simulator, outbox, idempotent sync, API, admin shows sale + stock movement; tests: duplicate sync, restart, interrupted sync, crash safety.
- **Slice 2 Ledger and posting engine**: journal, posting rules for sale/refund, balance constraint, test (c) for implemented types; stock authority and last-unit test (a).
- **Slice 3 Fiscal adapter**: FiscalProvider + mock, receipt labels, queue/retry/reconciliation, windows in the till UI.
- **Slice 4 Till operations**: cashier offline auth, sessions, float, variance.
- **Slice 5 Inventory and purchasing**: receiving, batches/expiry, adjustments, stocktake, PO + invoice basics.
- **Slice 6 Payments simulators**: intents, callbacks, timeouts, reconciliation, split tender.
- **Slice 7 Production (Module 13)**: recipes, batch orders, backflush with modifiers (test d), kitchen tickets, labels, traceability, costing reports, production postings.
- **Slice 8 Readiness**: export, backup/restore drill (test e), licence gating, imports, 500-product seed, i18n completion, hardening, real VSDC provider once RRA access exists.
Each slice ends with demo, test results, PROGRESS.md and CLAUDE.md update, and your approval.

## 10. Seed data ("Demo Supermarket")
~500 realistic Rwandan products (staples such as rice, beans, maize flour, cooking oil, sugar, Inyange/Skol/Bralirwa-style beverage categories described generically, fresh produce, meat, bakery, dairy), real-looking EAN-13 test barcodes (prefix reserved for demo), 10-15 suppliers, tax categories A-D, a meatball recipe (mix sub-recipe + packed box), a coffee menu with size/milk/extra-shot modifiers, sample POs, receipts and a week of sales. Generated deterministically by `tools/seed` so it can be rebuilt. Brand names are not used as real trademarks in data: generic names only.
