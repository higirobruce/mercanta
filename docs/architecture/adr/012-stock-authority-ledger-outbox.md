# ADR 012: Stock authority, ledger and outbox
Status: Accepted
## Context
Fiscal rule S3 §7.30 forbids receipts for goods when stock is short, yet tills may be offline from the central server. The brief demands a "two tills sell the last unit" test with reconciliation.
## Decision
1. Stock truth is an append-only `stock_movement` ledger; balances are derived (materialised view/projection, rebuilt from the ledger).
2. The **store server** (on-prem API) is the live stock authority for the store; tills on the store LAN reserve/check against it. If a till loses the store server, it falls back to a conservative cached estimate: a configurable safety buffer per item (default: sell only if cached qty minus a till-share of recent sales >= quantity). Sales are still recorded; any oversell discovered at sync is an exception report item (negative stock flagged, adjustment movement created, no silent edit), because the receipt has already been issued.
3. Sales are append-only events (UUIDv7 + idempotency key `(terminalId, seq)`); the API accepts each at most once; the sale transaction, stock movements, journal entry and fiscal-document row are created in one PostgreSQL transaction together with an `outbox_event` row.
4. The test "two tills, last unit" asserts: online = second sale refused; store-server-offline = bounded oversell, flagged and reconciled via adjustment movement.
## Consequences
Where fiscal rule and offline availability conflict, the rule wins at the till; the residual risk is documented and measured by the test.
