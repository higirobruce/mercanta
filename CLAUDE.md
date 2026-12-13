# CLAUDE.md: Mercanta

On-premises, offline-first supermarket OS for Rwanda. Read `docs/00-concept.md` (source of truth), then `docs/PROGRESS.md` (current state).

## Status
Design phase complete in draft; **no application code yet**. Next: Slice 0/1 (see `docs/04-technical-blueprint.md` §9) after the user approves the design documents.

## Commands
None yet. When Slice 0 lands, document here: `pnpm install`, `pnpm build`, `pnpm test`, `pnpm lint`, `docker compose up`, `pnpm db:migrate`, `pnpm seed`, `pnpm test:e2e`, `tools/backup-restore-drill.sh`.

## Architecture summary
- pnpm + Turborepo monorepo: `apps/{api,backoffice,pos,kitchen}`, `packages/{domain,contracts,hardware,fiscal,payments,ui,config}`, `tools/`, `docker/`.
- NestJS + Prisma + PostgreSQL (raw SQL migrations for triggers/constraints), Redis + BullMQ with transactional outbox, Keycloak for back office, Tauri 2 + React + native SQLite for the Windows till.
- ADRs in `docs/architecture/adr/` (001-013). ADR 003 (POS storage) is Proposed until the benchmark is run.

## Non-negotiable rules
1. No floats for money or quantity: `decimal.js`, strings over the wire, NUMERIC in Postgres.
2. Ledgers (stock, journal), sales, fiscal documents, audit log are append-only; corrections are reversals.
3. Journal entries must balance (DB constraint + tests). Stock balances are derived from movements.
4. Sync is idempotent, resumable, at-least-once with server dedup; key `tillId:seq`.
5. A sale and its fiscal document are separate lifecycles; never display unacknowledged as fiscalized. Never claim RRA compliance.
6. `packages/domain` has no framework imports; hardware, fiscal and payments sit behind interfaces with simulators.
7. Nothing hardcoded for currency, language or tax; i18n keys in en/rw/fr.
8. Every operational table has tenant_id, company_id, branch_id, location_id; every table registers a data exporter.
9. Tills never depend on Keycloak or the central server to complete a cash sale within the windows.

## Key facts from RRA material (see `docs/requirements/fiscal-open-questions.md`)
24 h VSDC offline limit; no receipt without VSDC response; no goods receipt when stock is short; refund = cancellation referencing original. Unverified items are listed there.

## Conventions
Small commits with meaningful messages; each slice ends with demo, tests, updated PROGRESS.md and CLAUDE.md; ask the owner before moving to the next slice.
