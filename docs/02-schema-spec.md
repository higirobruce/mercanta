# PostgreSQL schema specification

Summary first. Prisma migrations are the only migration source (ADR 001); constraints and triggers Prisma cannot express live in raw SQL migration files in `apps/api/prisma/migrations/`. Money `NUMERIC(18,4)`, quantity `NUMERIC(18,6)` (ADR 006). Ids: UUIDv7 (time-ordered) as `uuid`. All timestamps `timestamptz` UTC. Schemas: `core`, `catalog`, `inventory`, `sales`, `purchasing`, `finance`, `fiscal`, `production`, `sync`, `reporting` (views).

## 1. Conventions
- Every operational table: `tenant_id`, `company_id`, `branch_id`, `location_id` (nullable where meaningless), `created_at`, `created_by`. Row-level security on `tenant_id` (ADR 010).
- Ledger and event tables are append-only: `BEFORE UPDATE OR DELETE` trigger raises an exception. Corrections are new rows (reversals).
- Soft state changes only on master data (`archived_at`), never on transactions.
- Every table registers a data exporter (ADR 009).
- Naming: snake_case, plural table names, `*_id` foreign keys, enums as PostgreSQL enums or lookup tables for values that evolve (tax category, reasons).

## 2. Core entities (by schema)
**core**: `tenant`, `company`, `branch`, `location` (type: shop, warehouse, kitchen, bar), `till` (device id, public key, offline_window_hours), `app_user` (keycloak_sub, status), `role`, `user_role`, `cashier_credential` (user_id, pin_hash, algo params, version, revoked_at), `audit_log` (append-only: actor, action, entity, before, after, ip), `license` (signed blob, edition, flags), `setting`, `consent` (customer_id, purpose, granted_at, withdrawn_at, text_version).

**catalog**: `unit` (code, dimension), `unit_conversion` (from, to, factor NUMERIC(24,12), product_id nullable), `tax_category` (code A-D, rate, rra_code), `category`, `product` (sku unique per company, names jsonb {en,rw,fr}, base_unit_id, tax_category_id, flags is_stocked/is_sold/is_purchased/is_produced/track_batch/track_expiry, weighed), `barcode` (code unique per company, product_id, unit_id, qty_factor, embedded_type none|price|weight), `price_list`, `price` (product_id, price_list_id, amount, tax_inclusive, valid_from, valid_to; no overlap exclusion constraint).

**inventory**: `stock_movement` (id, occurred_at, product_id, location_id, batch_id nullable, quantity signed, unit_id, unit_cost, movement_type enum {receipt, sale, sale_return, adjustment, wastage, transfer_out, transfer_in, production_consume, production_output, stocktake, opening}, source_type, source_id, idempotency_key unique, reversal_of nullable). Indexes `(product_id, location_id, occurred_at)`, `(source_type, source_id)`. `stock_balance` (materialised view / projection of sum by product, location, batch; rebuildable). `batch` (product_id, lot_code, received_at, expiry_date, supplier_id, origin: purchase|production, production_batch_id). `stocktake`, `stocktake_line`. `stock_reservation` (till reservations with TTL). `cost_layer` (weighted average per product/location).

**sales**: `sale` (id = client UUIDv7, till_id, terminal_seq, idempotency_key unique, cashier_id, cashier_bundle_version, session_id, occurred_at_local, received_at, status, totals: subtotal, discount, tax, total, currency; sync_origin online|offline), `sale_line` (snapshot: product_id, product_name, sku, unit_code, quantity, unit_price, tax_category_code, tax_rate, line_total, tax_amount, batch_id nullable, modifiers jsonb, recipe_id nullable), `sale_payment` (method, amount, tendered, change, payment_intent_id nullable), `sale_refund` (original_sale_id, original_line_id, quantity). Unique `(till_id, terminal_seq)`. Quantity refunded per line cannot exceed sold (checked in a constraint trigger).
`till_session` (opened_by, float, closed_at, counted_cash, expected_cash, variance), `cash_movement` (in/out, reason).

**purchasing**: `supplier`, `purchase_order` + `_line` (state machine), `goods_receipt` + `_line` (batch, expiry, cost), `supplier_invoice` + `_line`, `ap_payment`.

**finance**: `account` (chart), `fiscal_period` (open|closed), `journal_entry` (id, posting_type, source_type, source_id, posted_at, period_id, status posted|reversed, unique `(source_type, source_id, posting_type)` for idempotent posting), `journal_line` (entry_id, account_id, debit NUMERIC(18,4) >= 0, credit >= 0, check exactly one side > 0, currency). Deferred constraint trigger: for each entry, `SUM(debit) = SUM(credit)` at commit. `posting_rule` (type > account mapping, configurable), `expense`.

**fiscal**: `fiscal_document` (sale_id, receipt_label NS|NR|CS|CR|TS|TR|PS, status pending|submitted|acknowledged|rejected|reconciliation_required, provider, request jsonb, response jsonb, receipt_no, sdc_id, internal_data, signature, qr_payload, submitted_at, acknowledged_at, attempts, next_retry_at, original_document_id for cancellations). Unique per (sale_id, receipt_label) for NS. `fiscal_provider_config`.

**payments (in finance)**: `payment_intent` (id, provider, amount, currency, reference, status initiated|pending|authorized|settled|failed|reversed|pending_reconcile, provider_ref unique per provider, expires_at), `payment_event` (append-only callbacks), `payment_reconciliation`.

**production**: `recipe` (output product, version, yield_pct, status), `recipe_line` (ingredient product or sub-recipe, quantity, unit, trim_factor, waste_factor), `modifier_group`, `modifier` (price_delta, recipe_delta jsonb of ingredient quantity changes, applies_to), `production_order` (state machine, planned qty, actual qty, location), `production_consumption` (order_id, ingredient batch_id, quantity), `production_batch` (finished batch_id, quantity, expiry, label_printed_at), `kitchen_ticket` (sale_line_id, station, status, order_number per day).

**sync**: `outbox_event` (id, aggregate, type, payload, created_at, published_at), `inbox_dedup` (idempotency_key primary key, result_ref, received_at), `terminal_cursor` (till_id, last_acked_seq, last_sync_at), `sync_conflict` (till_id, kind, details, resolved_at, resolution).

**reporting** (views, read-only role `mercanta_report`): `v_sales_daily`, `v_sales_by_product`, `v_stock_on_hand`, `v_stock_valuation`, `v_expiry_watch`, `v_till_variance`, `v_recipe_cost`, `v_recipe_variance`, `v_trial_balance`, `v_lot_trace`. Versioned: breaking changes need `_v2`.

## 3. Critical constraints and invariants (enforced in the database)
1. `journal_entry` balances at commit (deferred constraint trigger).
2. `stock_movement`, `journal_*`, `sale*`, `fiscal_document` (except status columns by a restricted function), `audit_log`, `payment_event`: no UPDATE/DELETE.
3. `sale.idempotency_key` and `(till_id, terminal_seq)` unique: replay inserts nothing (mandatory test b).
4. Goods stock cannot go negative at the store authority: `stock_balance` check at reservation time (ADR 012); oversell found at sync creates `sync_conflict` + adjustment movement.
5. Posting to a closed `fiscal_period` rejected.
6. Recipe graph acyclic (checked in application and by a trigger on `recipe_line`).
7. `fiscal_document` never moves to `acknowledged` without receipt_no, signature and internal_data present.
8. Refund quantity per original line <= sold quantity.

## 4. Local POS store (SQLite, not part of the Prisma schema)
Tables: `catalogue_item`, `barcode`, `price`, `tax_category`, `cashier_bundle`, `sale_event` (append-only; id, seq, payload JSON, committed_at), `outbox` (seq, state pending|sent|acked, attempts), `sync_state` (cursor, last_sync_at, fiscal_window_started_at), `device_config`. WAL mode, `synchronous=FULL` for sale commits (ADR 003). Schema versions via numbered SQL migrations shipped with the app.

## 5. Posting rules (default chart, configurable)
- Sale: Dr Cash/Mobile money clearing, Cr Sales revenue, Cr VAT payable; Dr COGS, Cr Inventory (cost at movement).
- Refund: reverse of the above.
- Goods receipt: Dr Inventory, Cr GRNI (goods received not invoiced); supplier invoice: Dr GRNI (+ input VAT), Cr Accounts payable.
- Adjustment/wastage: Dr Inventory loss, Cr Inventory.
- Till variance: Dr/Cr Cash over-short, Cr/Dr Cash.
- Production: consume raw materials: Dr WIP, Cr Raw materials; output: Dr Finished goods, Cr WIP; yield/waste variance to Production variance; sale of produced item: Dr COGS, Cr Finished goods. Backflush items post raw materials straight to COGS at sale.
Every type above has a balance test.

## 6. Open points
Partitioning of `stock_movement`/`journal_line` by month is deferred until volume data exists; RLS performance to be measured in Slice 0.
