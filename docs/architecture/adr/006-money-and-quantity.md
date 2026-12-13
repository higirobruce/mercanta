# ADR 006: Money and quantity
Status: Accepted
## Options
1. PostgreSQL NUMERIC(18,4). 2. Integer minor units (BIGINT). 3. Floats (rejected).
## Decision
Persistent money: `NUMERIC(18,4)` in PostgreSQL with a currency code per document; TypeScript uses `decimal.js` (strings over the wire, never JS numbers). Quantities: `NUMERIC(18,6)` (weighed goods, recipe fractions), unit stored with every quantity. Rounding rules (half-up at line level, tax computed per RRA tax-category totals) live in `packages/domain` with property tests. RWF has no minor unit; the 4 decimals exist for unit costs, recipe costing and tax intermediates, and documents round to the currency's precision at the end. Note: the concept's Slice 1 wording "integer minor units" is satisfied by deterministic decimal arithmetic with rounding to the currency's precision; the local SQLite store keeps amounts as TEXT decimals. Sale lines snapshot product name, SKU, unit, tax category and price at sale time. Fiscal fields follow RRA formats (18,2 amounts).
## Consequences
Slightly slower than ints; eliminates mixed-unit bugs for costing. Currency is configuration, never hardcoded.
