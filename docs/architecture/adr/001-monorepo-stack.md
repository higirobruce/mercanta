# ADR 001: TypeScript monorepo, NestJS, Prisma on PostgreSQL
Status: Accepted
## Context
One small team, shared pricing/tax/ledger logic needed in API, POS and back office. On-prem installs need few moving parts.
## Options
1. TypeScript monorepo (pnpm + Turborepo), NestJS API, Prisma + PostgreSQL. 2. Java/Spring + separate JS front ends. 3. Go API + TS front ends.
## Decision
Option 1. `packages/domain` holds pure logic (pricing, tax, ledger, costing) with no framework imports and runs in the API, POS and tests. Prisma migrations are the single migration source; raw SQL (via `$queryRaw` / SQL migration files) is allowed for ledger constraints, triggers, partitioning and reporting views. DB-level guards: append-only triggers on ledger tables, deferred constraint that each journal entry balances.
## Consequences
One language and shared types. Prisma cannot express triggers/check constraints: they live in hand-written migration SQL, reviewed like code. The VSDC sidecar is the one Java component (supplied by RRA).
## Revisit when
Reporting load or ledger throughput outgrows Prisma's query layer.
