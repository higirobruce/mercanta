# Progress

Last updated: 2026-12-13

## Done
- Design set (draft) and ADRs 001-013; fiscal research from primary RRA documents.
- Owner decisions: Windows touchscreen first; per-installation licensing; vendor-level RRA certification; **fiscal window expiry blocks normal sales** (Q1).
- **Slice 0**: pnpm/turbo monorepo, `packages/{domain,contracts,hardware}`, Prisma + append-only migrations, CI workflow, dev Compose file, seed infrastructure, storage benchmark (`docs/architecture/benchmarks/pos-storage.md`).
- **Slice 1**: barcode/SKU scan > cart > cash > durable SQLite commit (sale event + outbox atomic) > ESC/POS simulator receipt > resumable idempotent sync > API (sale, lines snapshot, stock movement, outbox) > back office shows sale + ledger movement + derived stock. Operational (72 h) and fiscal (24 h) windows with warnings and sale blocking.

## Test status (all green at last run)
- domain 12, hardware 3, API integration 9, till agent 8 + kill -9 crash test 1, Playwright E2E 1 (offline sale, network cut, terminal restart, sync, back office).
- Mandatory tests so far: (b) duplicate sync submission: done (API + till). (a) two tills last unit: **server-side variant done** (both receipts accepted, exactly one flagged OVERSOLD, balance -1, advisory-lock serialised); the online variant (second sale refused via stock reservation) is Slice 2. (c) double-entry balance: Slice 2. (d) backflush with modifiers: Slice 7. (e) backup/restore drill: Slice 8.

## Not built / placeholders (important)
- Admin API auth is a static key; Keycloak not wired. No cashier PIN login (till uses a fixed cashier id). No fiscal provider yet (receipts say "NOT A FISCAL RECEIPT"; the fiscal window is confirmed by any successful server sync, i.e. a mock). No journal/posting engine, no stock reservation endpoint, no refunds/voids, no till sessions.
- Till runs as a Node agent + browser UI, not inside Tauri; no real printer/scanner/drawer/scale drivers (ADR 011 deviation note).
- Back office is plain Next.js pages, no shadcn/ui yet; i18n only in the till UI (en/rw/fr first drafts, need native review); the back office is English only.
- Seed has 18 demo products, not ~500; no recipes/coffee menu yet.
- Storage benchmark ran on a VM: fsync cost unrealistic, SQLite-WASM unmeasured, no power-pull test (ADR 003).
- Redis/BullMQ present only as compose service and outbox table; the relay is not implemented.

## Open items from earlier
RRA: read remaining VSDC sections and the checkpoints Excel; confirm vendor-level certification and test environment access. Law No. 058/2021 legal review. BI licence check (deferred).

## Next (proposed Slice 2)
Stock reservation endpoint with last-unit refusal (completes test a), journal + posting rules for sale/refund with DB balance constraint (test c), refunds referencing the original sale, outbox relay to BullMQ, and Keycloak/PIN auth if you want it earlier. Awaiting your approval of Slice 1 before starting.
