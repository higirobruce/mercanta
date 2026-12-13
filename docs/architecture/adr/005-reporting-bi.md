# ADR 005: Reporting and BI
Status: Accepted
## Context
Metabase OSS is AGPL, a problem for bundling in a commercial product.
## Options
1. Bundle Metabase OSS. 2. Built-in reports plus documented read-only SQL views. 3. Embed a permissively licensed tool (e.g. Apache-2.0 Superset) .
## Decision
Option 2. Reports are built into the back office from versioned SQL views (`reporting.*`) and projections maintained by BullMQ jobs. A read-only DB role is documented so customers can connect their own BI tool. Embedded BI is optional; any candidate needs a written licence check before adoption (not done).
## Consequences
Fewer features at first; no AGPL exposure; view schema becomes a versioned public contract.
## Revisit when
Customers demand ad-hoc analytics beyond the built-in reports.
