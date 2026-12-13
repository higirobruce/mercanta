# ADR 014: FiscalProvider, deferred fiscalization, provisional ticket

Status: accepted for Slice 3 (draft; needs RRA confirmation)

## Context
RRA CIS rules (docs/requirements/fiscal-open-questions.md): a receipt number exists only after the VSDC responds (S3 §10); refunds are cancellations referencing the original (S3 §7.17); the VSDC stops after 24 h without RRA connectivity (S2 §2.2).

## Decision
- `packages/fiscal` defines `FiscalProvider` (`submit`, `health`, idempotent per document id) and `MockVsdc` (HMAC signatures, per-kind counters, cancel-once, 24 h stop, fault switches). No real VSDC client exists yet; nothing claims RRA compliance.
- The store server fiscalizes accepted sales and refunds in order (NS before the NR that references it) and stores the provider response in append-only `fiscal_document`. Only a stored response may be shown as fiscalized. Provider outage never blocks accepting a sale into the ledger; the document stays unfiscalized and is retried.
- The till pulls its documents (cursor) with the provider's last confirmed RRA contact. **The fiscal window now runs from that contact**, not from till sync time. Expiry still blocks sales (Q1).
- At the till, the sale ticket is printed immediately and says NOT A FISCAL RECEIPT. After the document arrives, reprints carry the provider data and the note that it was fiscalized after the sale.

## Known deviation (open question for RRA)
Printing a provisional ticket before the VSDC response is not what S3 §10 describes. It exists to keep the till usable when the store server is unreachable. If RRA requires a fiscal receipt at the moment of sale, the till must refuse sales whenever the VSDC cannot answer, which would end offline selling. To be settled with RRA in writing; until then this is a mock and not a compliant flow.
