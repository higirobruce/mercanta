# Fiscal (RRA EBM / VSDC): verified facts and open questions

Status as of 2026-12-13. **Nothing here is verified against primary RRA documents.** The session's network blocked `www.rra.gov.rw` (DNS failure, host not in the allowlist), so the RRA pages and PDFs could not be read. Every item below comes from web-search result snippets only. Mercanta makes no compliance claim.

## What the search results indicated (unverified, secondary)
| # | Claim | Source seen | Status |
|---|-------|-------------|--------|
| 1 | RRA publishes a "Technical Specification of CIS for VSDC", v1.0, March 2018 (`.../20180328_tspe_cis_v4.pdf`). It describes the VSDC as a software module between the Certified Invoicing System (CIS) and RRA. | Search snippet | Not read; may be outdated |
| 2 | A VSDC API document (v1.0.5) is referenced by RRA and third parties. | Concept doc; third-party summary | Not read |
| 3 | Certification applications go by email to an RRA certification mailbox. Two spellings were seen (`cis_sdc_...` vs `cis_sde_...`). | RRA "about EBM" snippet; Thomson Reuters summary | Conflicting; do not use either until confirmed |
| 4 | EBM 2.1 is described by a vendor guide as double-entry software suited to ERP users, VSDC being the usual route. | Third-party blog | Unverified |
| 5 | The concept document states a 24-hour connectivity-related restriction on receipt numbering after signatures are issued. | `docs/00-concept.md` §3 | Not independently confirmed |

## Open questions (must be answered from primary RRA material or in writing from RRA)
1. Which specification is current for a vendor CIS: the 2018 CIS-for-VSDC document, a newer EBM 2.1 document, or both?
2. Is the VSDC a locally installed service per taxpayer, or a hosted RRA endpoint? What are its transport, authentication and device-registration rules?
3. Exact offline rules: how long may a CIS issue receipts without reaching the VSDC/RRA, and what must be queued and resubmitted?
4. Receipt types and fields required (sale, refund, copy, proforma, training mode), tax-category codes, and QR/signature content on the printed receipt.
5. Certification steps, test environment/sandbox availability, fees, timelines, and whether vendor-level certification covers all customers (decision taken: pursue vendor certification).
6. Required data retention, audit access and reporting (Z/X reports).

## Design consequences already fixed (independent of the answers)
- All fiscal behaviour sits behind a `FiscalProvider` interface; Slice 1 ships only a mock implementation.
- A sale and its fiscal document are separate lifecycles (Pending → Submitted → Acknowledged / Rejected → Reconciliation Required). An unacknowledged document is never shown as fiscalized.
- Local POS availability target is 72 h; fiscal receipt issuance follows whatever offline limit RRA confirms (possibly shorter).

## To unblock research
Allow `www.rra.gov.rw` (and `myrra.rra.gov.rw`) in the session's network settings, then the primary documents can be read and this file updated.
