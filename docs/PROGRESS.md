# Progress

Last updated: 2026-12-13 (Slice 4 complete, awaiting approval)

## Done
- Design set (draft) and ADRs 001-013; fiscal research from primary RRA documents.
- Owner decisions: Windows touchscreen first; per-installation licensing; vendor-level RRA certification; **fiscal window expiry blocks normal sales** (Q1).
- **Slice 0**: pnpm/turbo monorepo, `packages/{domain,contracts,hardware}`, Prisma + append-only migrations, CI workflow, dev Compose file, seed infrastructure, storage benchmark (`docs/architecture/benchmarks/pos-storage.md`).
- **Slice 1**: barcode/SKU scan > cart > cash > durable SQLite commit (sale event + outbox atomic) > ESC/POS simulator receipt > resumable idempotent sync > API (sale, lines snapshot, stock movement, outbox) > back office shows sale + ledger movement + derived stock. Operational (72 h) and fiscal (24 h) windows with warnings and sale blocking.

- **Slice 2**: ledger (chart of accounts, journal with DB-enforced balance, posting rules for sale/refund/adjustment/opening), refunds referencing the original sale (till offline-capable, server rejects over-refund), stock reservation (online, 10 min TTL, all-or-nothing) with last-unit refusal, conservative offline stock share, OVERSOLD reconciliation via ledgered adjustment, outbox relay to BullMQ (jobId = event id, at-least-once), back office Ledger/Exceptions pages and refunds on sale detail.
- **Slice 3 (fiscal)**: `packages/fiscal` (`FiscalProvider`, `MockVsdc` with fault switches), append-only `fiscal_document`, server-side ordered fiscalization (NS before NR, retry on outage, permanent refusals become `FISCAL_REJECTED` exceptions), till pulls documents + provider RRA contact, fiscal window driven by that contact, receipts/reprints show provider data only when acknowledged, back office Fiscal page and fiscal block on sale detail, ADR 014.
- **Slice 4 (people and shifts)**: `packages/auth` (scrypt PIN hashes, Ed25519-signed credential bundles, lockout), `cashier` table + admin create/PIN/revoke, signed per-till bundle endpoint, till offline login with persisted lockout and stale-bundle refusal, key pinning, till sessions (open float, cash in/out, close with counted cash), server-recomputed expected cash with variance posted to 5200, supervisor/manager PIN approval for refunds and cash-out, `REVOKED_CREDENTIAL` flagging, login/session/approval UI, back office Sessions page, OIDC JWT guard (tested with local tokens only). ADR 004 notes the deviations.

## Test status (all green at last run)
- domain 19, auth 4, fiscal 4, hardware 3, API integration 39, till agent 23 (+ kill -9 crash test), Playwright E2E 2 (adds cashier login, wrong PIN, session open/close with variance reaching the ledger).
- Mandatory tests: (a) two tills last unit: **done** (online race, offline, offline with enough stock, OVERSOLD reconciliation). (b) duplicate sync: done. (c) double-entry balance after every implemented posting type (opening, sale, refund, adjustment, reconciliation) plus DB constraint rejections: **done for implemented types**; purchase/GRN/payment/production postings come with their slices. (d) backflush with modifiers: Slice 7. (e) backup/restore drill: Slice 8.

## Not built / placeholders (important)
- Back-office OIDC guard exists but is untested against a real Keycloak; the static dev key is still the default when OIDC is not configured. The till CLI requires login; library/tests default to a fixed cashier id. Fiscal provider is a mock (no real VSDC client, no RRA certification); the provisional-ticket flow deviates from S3 §10 (ADR 014). No voids, no discounts, no refund of non-cash tenders, no manager lockout override, no per-role permission matrix, no audit table for credential changes.
- Till runs as a Node agent + browser UI, not inside Tauri; no real printer/scanner/drawer/scale drivers (ADR 011 deviation note).
- Back office is plain Next.js pages, no shadcn/ui yet; i18n only in the till UI (en/rw/fr first drafts, need native review); the back office is English only.
- Seed has 18 demo products, not ~500; no recipes/coffee menu yet.
- Storage benchmark ran on a VM: fsync cost unrealistic, SQLite-WASM unmeasured, no power-pull test (ADR 003).
- Outbox relay publishes to BullMQ when `REDIS_URL` is set; there are no consumers yet (reporting/notifications). Needs Redis in CI (added).

## Open items from earlier
RRA: read remaining VSDC sections and the checkpoints Excel; confirm vendor-level certification and test environment access. Law No. 058/2021 legal review. BI licence check (deferred).

## Next (proposed Slice 5)
Inventory: goods receipt (GRN) with posting, stock take with variance, product/price management in the back office, expiry/batch basics. Before that, items I would like your call on: encryption of the till store (needs the Tauri shell), per-role permission matrix, manager lockout override. Awaiting your approval of Slice 4.
