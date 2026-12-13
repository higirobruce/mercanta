# UI/UX specification per role

Summary: three surfaces: **Till** (Tauri/React, touch, 1280x800 and up, offline-first), **Back office** (Next.js, shadcn/ui, desktop/tablet), **Kitchen/Bar screen** (large-type ticket display). Languages en / rw / fr switchable per user; currency and number formats from locale config. Touch targets >= 48 px; every action reachable without a keyboard on the till; high-contrast theme.

## 1. Global rules
- Status bar on every till screen: network, sync queue size, **operational window remaining**, **fiscal window remaining**, cashier, till number. Amber at 50%/20 h, red at 80%/22 h, blocking dialog at expiry (ADR 007).
- Never show a sale as "fiscalized" unless the fiscal document is acknowledged; show "Fiscal pending" otherwise.
- Destructive or privileged actions (void, discount over limit, price override, refund) ask for a supervisor PIN, recorded in audit.
- Errors name the cause and the next step; no raw codes shown alone.

## 2. Cashier (Till)
Screens: Login (PIN/badge, big keypad) > Open session (float count) > **Sale** > Payment > Receipt done > Close session.
- Sale: left 60% cart (line, qty, price, total), right 40% quick keys/search/category tiles; scan always focused; weighed item shows live scale weight; last scanned item shown large; customer display mirrors cart.
- Modifier sheet slides up for food items (size, extras, milk) with live price; kitchen ticket prints/sends on payment.
- Payment: Cash (quick-tender buttons, change), Mobile money (phone entry, pending state, timeout, retry), Card. Split tender supported.
- Offline: banner "Working offline, sales are saved and will sync"; payment methods that need network are disabled with explanation.
- Acceptance: a trained cashier completes a 5-item cash sale in <= 6 taps/scans plus tender; every state reachable by touch.

## 3. Supervisor (Till + back office)
Approvals queue (voids, refunds, discounts); till session review and variance explanations; stale-credential warnings; reprint (COPY-marked) receipts.

## 4. Store manager (Back office)
Dashboard: today's sales, open tills, sync health per till, low stock, expiry watch, fiscal queue (pending/rejected), cash variances. Sales list with drill-down to lines, payments, fiscal status and **stock movements** (Slice 1 demo). Prices, promotions (later), users, till settings (offline window), stock exceptions (oversell flags from sync), reports with export.

## 5. Storekeeper
Goods receiving against PO (scan, batch, expiry, quantity vs ordered, tolerance warning), adjustments and wastage with reasons, stocktake with scan counting and variance review, stock card per product (the ledger), batch/expiry list with FEFO hints.

## 6. Purchaser
Suppliers, PO create/submit, approval status, receipts history, supplier invoice entry and payables list.

## 7. Accountant
Chart of accounts, journal browser (with source drill-through), trial balance, period close, cash book, till variance postings, export.

## 8. Kitchen / bar staff
Screen or printer per station: ticket queue with order number, items with modifiers, "ready" button which calls the number on the customer display; batch production: today's plan, start order, record actual quantities, print best-before labels; recipe viewer with cost per portion (manager only).

## 9. Owner
Margin by product and recipe, theoretical vs actual usage variance, wastage trends, licence/edition status, backup status, data export button.

## 10. Design system
shadcn/ui components shared in `packages/ui`; tokens for colour/spacing; semantic status colours (ok/warn/blocked) never the only cue (icon + text); i18n keys only, no inline strings; skeleton states; keyboard shortcuts in back office. Wireframes to be produced per slice alongside the slice's tests (Slice 1: till sale screen, receipt, admin sales detail).
