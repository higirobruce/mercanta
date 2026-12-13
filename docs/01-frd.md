# Mercanta Functional Requirements Document (FRD)

Status: draft for review. Source: `docs/00-concept.md` plus the engineering brief.

## 0. Summary and decisions first
- 13 modules (list below). **The concept document does not contain a 12-module list, an MVP section or a test section; the lists in §1, §2 and §4 are derived by me and need your confirmation** (you approved deriving them).
- Verified RRA constraints change two concept assumptions: fiscal receipts cannot be issued offline beyond 24 h and not without a VSDC response; goods receipts cannot be issued when stock is short (`requirements/fiscal-open-questions.md`, ADR 007, ADR 012).
- Every requirement has an ID (`M04-R03`) and an acceptance criterion (AC). MVP flag: **MVP** or **Later**.

## 1. Modules (derived)
| # | Module | Domain (concept §4) |
|---|--------|-----|
| 01 | Platform: tenancy, users/roles, licence/editions, audit, backup, data export | Platform |
| 02 | Catalogue and units: products, barcodes, unit conversion, categories, tax categories | Retail |
| 03 | Pricing and promotions | Retail |
| 04 | Point of sale (offline-first till) | Retail |
| 05 | Till operations and cash management | Workforce |
| 06 | Inventory: ledger, locations, batches/expiry, adjustments, stocktake, transfers | Inventory |
| 07 | Purchasing and suppliers | Supply chain |
| 08 | Payments (cash, MTN MoMo, Airtel Money, card terminal) | Finance |
| 09 | Fiscal (EBM/VSDC via FiscalProvider) | Fiscal |
| 10 | Finance: double-entry ledger, expenses, cashbook | Finance |
| 11 | Customers and loyalty (consent-based) | Retail |
| 12 | Reporting and dashboards | Platform |
| 13 | In-store production and food service | Production |

## 2. MVP boundary (derived)
MVP = slices 0-6 of concept §7 plus Module 13 batch + backflush core: modules 01, 02, 04, 05, 06 (ledger, receiving, adjustments, batches), 07 (PO + goods receipt, supplier invoice basic), 08 (cash + simulators), 09 (FiscalProvider + mock; real VSDC after certification access), 10 (posting engine), 13 (recipes, batch orders, backflush, modifiers, labels). **Later** (deferred): promotions beyond simple discounts, stock transfers between branches, three-way matching automation, customer credit accounts, vouchers, advanced dashboards, Android till, imports beyond products/suppliers/opening stock.

## 3. Requirements and acceptance criteria

### M01 Platform
- M01-R01 (MVP) Hierarchy tenant > company > branch > location > till (ADR 010). AC: a second branch can be created without schema change; every operational row has branch_id and location_id.
- M01-R02 (MVP) Roles/permissions: back office via Keycloak; roles Owner, Manager, Storekeeper, Purchaser, Accountant, Cashier, Supervisor, Kitchen. AC: permission matrix test; every privileged action writes an audit record (who, when, before/after).
- M01-R03 (MVP) Signed-licence feature flags per edition (ADR 008). AC: removing a flag hides the feature in UI and rejects API calls with 403 `FEATURE_NOT_LICENSED`; checkout and export keep working with an expired licence.
- M01-R04 (MVP) Full data export CSV+JSON with manifest (ADR 009). AC: export of the demo tenant re-imports to an identical row-count and checksum manifest.
- M01-R05 (MVP) Backup and restore drill script. AC: script backs up, restores into a clean database, and verifies ledger balance and row counts (mandatory test e).
- M01-R06 (MVP) Languages en, rw, fr; currency and locale are configuration. AC: no hardcoded "RWF" or strings outside i18n catalogues (lint rule).

### M02 Catalogue and units
- M02-R01 (MVP) Product with SKU, name (3 languages), category, tax category (A-D mapped), unit of measure, sellable/purchasable/stocked/produced flags. AC: sale lines snapshot name, SKU, unit, tax and price.
- M02-R02 (MVP) Multiple barcodes per product including pack barcodes with a conversion factor. AC: scanning a 6-pack barcode adds 6 base units.
- M02-R03 (MVP) Unit system with conversions (kg-g, l-ml, each-box), used by catalogue, purchasing, inventory and recipes. AC: conversion round-trips exactly with decimals.
- M02-R04 (MVP) Weighed items: price-embedded and weight-embedded EAN-13 parsing configurable per prefix. AC: parser test vectors for both formats including check digit.
- M02-R05 (Later) Variants/attributes beyond modifiers.

### M03 Pricing and promotions
- M03-R01 (MVP) Price lists per branch with effective dates; prices tax-inclusive or exclusive by configuration. AC: price history preserved; changes never alter past sales.
- M03-R02 (MVP) Manual discount with permission limits. AC: over-limit discount requires supervisor PIN.
- M03-R03 (Later) Promotions (multi-buy, happy hour, coupons).

### M04 Point of sale
- M04-R01 (MVP) Scan, quantity entry, manual search, cart, line void, cash tender and change. AC: scan-to-display p95 < 100 ms on target hardware (benchmark in repo).
- M04-R02 (MVP) Sale committed to local store (ADR 003) before the receipt prints; sale survives kill -9. AC: crash test, 0 lost committed sales in 10,000 iterations.
- M04-R03 (MVP) Offline operation within the operational window; visible indicators for sync state, operational window and fiscal window. AC: warnings at 50/80% and 20 h; hard stops per ADR 007.
- M04-R04 (MVP) Idempotent resumable sync (UUIDv7 + `(terminalId, seq)` key, server cursor). AC: duplicate submission creates one sale (mandatory test b); interrupted sync resumes without loss.
- M04-R05 (MVP) Receipt printing on ESC/POS 80 mm via printer adapter incl. simulator; receipt carries fiscal block when provided. AC: golden-file receipt tests.
- M04-R06 (MVP) Modifiers and variants at the till (Module 13 link): price delta and ingredient delta. AC: see M13-R05.
- M04-R07 (MVP) Hardware adapters with simulators: printer, scanner (HID), cash drawer, scale, customer display. AC: each adapter has a contract test run against its simulator.
- M04-R08 (Later) Suspended sales, returns without receipt.
- M04-R09 (MVP) Refund/void referencing the original receipt (fiscal cancellation rule). AC: an original can be refunded only once per line quantity.

### M05 Till operations
- M05-R01 (MVP) Cashier PIN/badge login offline (ADR 004). AC: revoked user blocked after next sync; stale bundle refused after validUntil.
- M05-R02 (MVP) Till session open/close with float, cash in/out, counted vs expected, variance report. AC: variance posts to the ledger.
- M05-R03 (Later) Blind close, multiple cash drawers per till.

### M06 Inventory
- M06-R01 (MVP) Append-only `stock_movement` ledger; balances derived. AC: rebuild of balances from the ledger equals live balances.
- M06-R02 (MVP) Goods receipt, adjustment (with reason), wastage, internal use. AC: each requires a permission and writes audit.
- M06-R03 (MVP) Batch/lot and expiry for flagged items; FEFO picking suggestion. AC: backflush and sales consume earliest-expiry first.
- M06-R04 (MVP) Stock authority and last-unit rule (ADR 012). AC: mandatory test (a), online and offline variants.
- M06-R05 (MVP) Stocktake with variance posting. AC: variance movements balance the ledger.
- M06-R06 (Later) Inter-branch transfers (in-transit state).
- M06-R07 (MVP) Weighted-average costing; cost layers per batch for production. AC: valuation report equals ledger sum.

### M07 Purchasing and suppliers
- M07-R01 (MVP) Suppliers, PO (Draft > Submitted > Approved > Partially Received > Received/Closed), goods receipt against PO with tolerance. AC: over-tolerance requires approval.
- M07-R02 (MVP) Supplier invoice entry linked to receipts, payables posting. AC: invoice posting balances.
- M07-R03 (Later) Automated three-way matching, requisitions.

### M08 Payments
- M08-R01 (MVP) `PaymentProvider` interface: initiate, reference, callback, timeout, reconcile. Adapters: cash, MTN MoMo simulator, Airtel Money simulator, card-terminal generic simulator. AC: a payment intent cannot be captured twice; timeout moves to Pending-Reconcile, never to Paid.
- M08-R02 (MVP) Split tenders (cash + mobile money). AC: totals reconcile.
- M08-R03 (Later) Real provider onboarding (out of scope for the first build).
- Mapping to RRA payment codes (01 cash, 05 card, 06 mobile money, 07 other).

### M09 Fiscal
- M09-R01 (MVP) `FiscalProvider` interface + mock + offline queue/retry/reconciliation. AC: an unacknowledged document is never displayed as fiscalized.
- M09-R02 (MVP) Receipt-label model NS/NR/CS/CR/TS/TR/PS, copies watermarked, refunds reference the original. AC: unit tests per label.
- M09-R03 (Later, gated on RRA access) VSDC provider: init, saveSales, stock/items sync, 24 h window handling. AC: certification checkpoint checklist.
- M09-R04 No document claims compliance until certification is granted.

### M10 Finance
- M10-R01 (MVP) Double-entry journal with posting rules per transaction type (sale, refund, goods receipt, supplier invoice, adjustment, production, till variance, expense). AC: after every posting type, debits equal credits (mandatory test c); DB constraint blocks unbalanced entries.
- M10-R02 (MVP) Chart of accounts configurable, periods with close. AC: posting to a closed period rejected.
- M10-R03 (Later) Expenses and cashbook UI, statements.

### M11 Customers and loyalty
- M11-R01 (Later in volume, MVP skeleton) Customer record with minimal data, consent records per purpose, points accrual. AC: no loyalty accrual without consent; erase/export per ADR 013.

### M12 Reporting
- M12-R01 (MVP) Built-in reports: sales by day/product/cashier, stock on hand and valuation, expiry, till variance, margin per product/recipe. AC: each backed by a documented SQL view; read-only DB role documented (ADR 005).
- M12-R02 (Later) Dashboards.

### M13 In-store production and food service
- M13-R01 (MVP) Recipes/BOMs: ingredients, yield %, trim/waste factor, sub-recipes (meatball mix > packed box; espresso + milk + syrup > latte), units via M02. AC: cost roll-up through two sub-recipe levels matches hand calculation; cycles rejected.
- M13-R02 (MVP) Batch production orders (Draft > Planned > In Progress > Completed/Cancelled): consume ingredients by FEFO lot, create finished batch with expiry, print label. AC: ledger shows consume + produce movements; yield variance recorded.
- M13-R03 (MVP) Make-to-order backflush: selling a recipe item consumes ingredients through the stock ledger in the same transaction as the sale. AC: mandatory test (d).
- M13-R04 (MVP) Traceability ingredient lot > finished batch > sale line, queryable both directions. AC: recall query returns affected sales for a lot.
- M13-R05 (MVP) Modifiers/variants (size, extra shot, milk type, sauce) change price and ingredient consumption. AC: latte large + extra shot + oat milk consumes the exact modified quantities and prices correctly.
- M13-R06 (MVP) Kitchen/bar ticket routing and order-ready numbering behind the hardware layer (printer or screen). AC: ticket per station; numbers reset daily.
- M13-R07 (MVP) Best-before label printing via label printer adapter + simulator.
- M13-R08 (MVP) Reports: true cost per portion, theoretical vs actual variance, margin per recipe. (Production planning from sales history: Later.)
- M13-R09 (MVP) Postings: raw materials > WIP/finished goods > COGS in the journal.

## 4. Mandatory automated tests
(a) Two tills selling the last unit online and offline with reconciliation (M06-R04). (b) Duplicate sync submission (M04-R04). (c) Double entry balances after every posting type (M10-R01). (d) Backflush with modifiers (M13-R03/R05). (e) Backup/restore drill (M01-R05). Plus the sync suite from concept §7: disconnection, server downtime, repeats, restarts, out-of-order events, duplicates, conflicting adjustments, expired sessions, recovery; and the property tests for decimals, FEFO and unit conversion.

## 5. Non-functional requirements
Scan latency p95 < 100 ms; sale commit durable before receipt; API p95 < 300 ms for normal reads on a 3-5 till store; RPO <= 24 h by default backup (configurable), RTO <= 2 h; all timestamps UTC with branch timezone Africa/Kigali; accessibility for touch (min 48 px targets); logs without personal data.

## 6. Out of scope for the first build
Real MoMo/Airtel/card onboarding, hosted SaaS, Android till, multi-branch transfers, e-commerce.
