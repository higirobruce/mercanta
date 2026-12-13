# Progress

Last updated: 2026-12-13 (Slice 2 complete, awaiting approval)

## Done
- Design set (draft) and ADRs 001-013; fiscal research from primary RRA documents.
- Owner decisions: Windows touchscreen first; per-installation licensing; vendor-level RRA certification; **fiscal window expiry blocks normal sales** (Q1).
- **Slice 0**: pnpm/turbo monorepo, `packages/{domain,contracts,hardware}`, Prisma + append-only migrations, CI workflow, dev Compose file, seed infrastructure, storage benchmark (`docs/architecture/benchmarks/pos-storage.md`).
- **Slice 1**: barcode/SKU scan > cart > cash > durable SQLite commit (sale event + outbox atomic) > ESC/POS simulator receipt > resumable idempotent sync > API (sale, lines snapshot, stock movement, outbox) > back office shows sale + ledger movement + derived stock. Operational (72 h) and fiscal (24 h) windows with warnings and sale blocking.

- **Slice 2**: ledger (chart of accounts, journal with DB-enforced balance, posting rules for sale/refund/adjustment/opening), refunds referencing the original sale (till offline-capable, server rejects over-refund), stock reservation (online, 10 min TTL, all-or-nothing) with last-unit refusal, conservative offline stock share, OVERSOLD reconciliation via ledgered adjustment, outbox relay to BullMQ (jobId = event id, at-least-once), back office Ledger/Exceptions pages and refunds on sale detail.

## Test status (all green at last run)
- domain 18, hardware 3, API integration 23, till agent 14 (+ kill -9 crash test), Playwright E2E 2 (offline sale/restart/sync/refund/back office; last-unit refusal).
- Mandatory tests: (a) two tills last unit: **done** (online race, offline, offline with enough stock, OVERSOLD reconciliation). (b) duplicate sync: done. (c) double-entry balance after every implemented posting type (opening, sale, refund, adjustment, reconciliation) plus DB constraint rejections: **done for implemented types**; purchase/GRN/payment/production postings come with their slices. (d) backflush with modifiers: Slice 7. (e) backup/restore drill: Slice 8.

## Not built / placeholders (important)
- Admin API auth is a static key; Keycloak not wired. No cashier PIN login (till uses a fixed cashier id). No fiscal provider yet (receipts say "NOT A FISCAL RECEIPT"; the fiscal window is confirmed by any successful server sync, i.e. a mock). No voids, no till sessions, no manager approval for refunds, no refund of non-cash tenders.
- Till runs as a Node agent + browser UI, not inside Tauri; no real printer/scanner/drawer/scale drivers (ADR 011 deviation note).
- Back office is plain Next.js pages, no shadcn/ui yet; i18n only in the till UI (en/rw/fr first drafts, need native review); the back office is English only.
- Seed has 18 demo products, not ~500; no recipes/coffee menu yet.
- Storage benchmark ran on a VM: fsync cost unrealistic, SQLite-WASM unmeasured, no power-pull test (ADR 003).
- Outbox relay publishes to BullMQ when `REDIS_URL` is set; there are no consumers yet (reporting/notifications). Needs Redis in CI (added).

## Open items from earlier
RRA: read remaining VSDC sections and the checkpoints Excel; confirm vendor-level certification and test environment access. Law No. 058/2021 legal review. BI licence check (deferred).

## Next (proposed Slice 3)
Fiscal adapter interface + mock VSDC (sale/refund submission, receipt numbers/QR, fiscal window driven by real acknowledgements), then till sessions/cashier PIN auth (ADR 004) and Keycloak for the back office. Awaiting your approval of Slice 2.
