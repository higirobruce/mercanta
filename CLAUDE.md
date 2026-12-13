# CLAUDE.md: Mercanta

On-premises, offline-first supermarket OS for Rwanda. Source of truth: `docs/00-concept.md`. Resume from `docs/PROGRESS.md`. Design set: `docs/01-frd.md`, `02-schema-spec.md`, `api/openapi.yaml`, `03-ux-spec.md`, `04-technical-blueprint.md`, ADRs in `docs/architecture/adr/`, fiscal facts and gaps in `docs/requirements/fiscal-open-questions.md`.

## Status
Slices 0-3 are built and tested (foundation; offline cash sale; ledger, refunds, reservations, outbox relay; fiscal provider interface + mock VSDC). Next: Slice 4 (cashier PIN/till sessions, Keycloak; see PROGRESS.md).

## Commands (repo root)
- `pnpm install`; `pnpm build`; `pnpm typecheck`; `pnpm test`; `pnpm test:e2e`
- DB: local PostgreSQL 16 (dev `mercanta`, tests `mercanta_test`, e2e `mercanta_e2e`; user/password `mercanta`). Start with `pg_ctlcluster 16 main start` in the cloud VM, or `docker compose -f docker/docker-compose.yml up -d`.
- `pnpm db:migrate` (prisma migrate deploy), `pnpm seed`, `pnpm --filter @mercanta/api dev`, `pnpm --filter @mercanta/pos agent`, `pnpm --filter @mercanta/backoffice dev`
- Benchmarks: `node --no-warnings tools/bench/storage-sqlite.mjs`, `node tools/bench/storage-idb.mjs`

## Layout
`apps/api` NestJS + Prisma (migrations in `apps/api/prisma/migrations`, hand-written SQL for triggers/views) · `apps/pos` till agent (`src/agent.ts`, `store.ts`, `server.ts`) + React UI (`src/ui`) · `apps/backoffice` Next.js (read-only Slice 1 pages) · `packages/domain` pure logic (money, pricing, windows, ids) · `packages/contracts` zod event schemas · `packages/fiscal` FiscalProvider + MockVsdc · `packages/hardware` printer interface + ESC/POS simulator · `tools/e2e` Playwright · `tools/bench`.

## Non-negotiable rules
1. No floats for money/quantity: `decimal.js` strings; NUMERIC in Postgres.
2. Ledgers, sales, audit are append-only (DB triggers). Corrections are reversals.
3. Stock balances are derived from `stock_movement`; journal entries must balance (`journal_line` balance is a deferred DB constraint).
4. Sync is idempotent and resumable; key `tillId:seq`; server cursor `ackedThroughSeq`; till resends anything above it.
5. Never present an unacknowledged fiscal document as fiscalized; never claim RRA compliance.
6. `packages/domain` has no framework imports; devices sit behind interfaces with simulators.
7. Sales stop when the operational window (72 h) or fiscal window (24 h) expires (owner decision).
8. Nest DI uses explicit `@Inject(Token)` (tsx/esbuild do not emit decorator metadata).
9. node:sqlite is loaded through `createRequire` (Vite strips the `node:` prefix).

## Known gaps / placeholders
Admin auth is a static API key (`x-api-key`, default `dev-admin-key`), a placeholder for Keycloak. Till auth is a device token; cashier PIN login (ADR 004) not built. Fiscal window = provider's last RRA contact (via store server). Real VSDC client (only the mock exists), Tauri shell, real hardware drivers, voids, BullMQ consumers: not built. Outbox relay runs only if `REDIS_URL` is set; API tests need Redis on 6379 (`redis-server --daemonize yes`). See PROGRESS.md.

## Conventions
Small commits; each slice ends with demo, tests, PROGRESS.md + CLAUDE.md updates, and owner approval before the next slice. Commit trailers per session attribution.
