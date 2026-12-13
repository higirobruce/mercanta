# ADR 009: Customer data ownership and export
Status: Accepted
## Decision
Full per-company export is a core feature: an export job produces a ZIP with one CSV and one JSON per entity group plus a manifest (schema version, row counts, SHA-256 per file). Runs from the back office and CLI, is independent of licence state, is audited, and includes ledger, sales, stock movements, catalogue, partners, recipes and attachments metadata. Import for migration shares the same manifest format.
## Consequences
Every new table must register an exporter; a CI test fails if a table has none.
