# ADR 015: Payments (mobile money, card) and split tenders

Status: accepted (Slice 6, simulators only)

## Decisions
1. **`PaymentProvider` interface** (`packages/payments`): `initiate`, `status`, `cancel`. Only simulators exist (`SimPaymentProvider`, behaviours approve/reject/hang/unreachable). No real gateway is onboarded.
2. **Non-cash payments are online only.** The till asks the store server to create a payment intent; offline it offers cash only, with a clear message. This avoids ever accepting a payment whose outcome cannot be verified.
3. **Intent state machine enforced by a DB trigger**: initiated -> pending -> captured | failed | cancelled | pending_reconcile; pending_reconcile -> captured | failed | cancelled. Terminal states are immutable, amount/method/till are immutable, provider reference is immutable once set, no deletes. Every transition is logged in append-only `payment_event`. Transitions use compare-and-set, so concurrent polls capture once.
4. **A timeout is never "paid".** Past `expiresAt` (2 min) an unanswered intent becomes `pending_reconcile`; the till shows "NOT CONFIRMED, do not release goods". A manager resolves it in the back office by asking the provider (`reconcile`, optionally cancelling a still-pending payment). A gateway that cannot be reached leaves the intent unsent; reconcile then answers 400 `NO_PROVIDER_REFERENCE`.
5. **The sale commits only against captured intents.** The till re-reads each intent from the server just before commit and builds the payload from the server's amount and reference. The server accepts a sale whose intent is not captured or is missing with a `PAYMENT_UNVERIFIED` conflict (the sale is a fact; the money is flagged), rejects reuse of an intent for a second sale (`PAYMENT_REUSED`) and rejects tender totals that differ from the sale total.
6. **Split tenders**: non-cash tenders are applied first, cash covers the remainder, change is given from cash only; non-cash may not exceed the total. Posting: Dr 1010 cash / 1020 mobile-money clearing / 1030 card clearing, Cr sales and VAT. The session's expected cash counts cash lines only.
7. **Captured money with no sale** (till crash after capture) is listed in the back office (`/payments`, "unused") after a 15 minute grace; never auto-resolved.

## Gaps and deviations
- Simulators only; real provider onboarding, webhooks and signed callbacks are not built.
- Clearing accounts 1020/1030 are never settled to the bank (no settlement or bank reconciliation yet).
- Refunds are cash-only; a refund of a non-cash sale is not routed back to the original tender.
- RRA payment-method codes (`paymentCodeOf`: cash 01, card 05, mobile money 06, mixed 07) are UNVERIFIED against the RRA specification.
- Customer phone numbers are stored on the intent (masked in admin lists); retention/erasure policy is part of the Law 058/2021 review.
