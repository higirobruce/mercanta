# Fiscal (RRA EBM / VSDC): verified facts and open questions

Last updated 2026-12-13. Primary sources read in full or in part on this date:

- [S1] RRA "About EBM" page, https://www.rra.gov.rw/en/about-ebm
- [S2] "RRA VSDC API Documentation", RRA_VSDC_DOC v1.0.5 (dated 16 April 2022; revision table entry 16/05/2023), https://www.rra.gov.rw/fileadmin/user_upload/VSDC_SPECIFICATION_DOCUMENT_v1.0.5_okay.pdf (read: §1-2, §3.1, §3.3.6.1 start, §4.1, §4.8-4.14)
- [S3] "Technical Specification of CIS for VSDC", Ver. 1.0, March 2018 (24 pp.), https://www.rra.gov.rw/fileadmin/user_upload/cisforvsdc_technical_specsnew.pdf (read: receipt types, CIS obligations §5-§10 and part of the receipt layout)

Mercanta makes **no compliance claim**. Verified below means "stated in the cited document"; it does not mean Mercanta has been tested against RRA or certified.

## Verified (from primary sources)
| # | Fact | Source |
|---|------|--------|
| 1 | Every person doing taxable activity must issue EBM invoices for every transaction (Tax Procedure Law 020/2023); non-issuance carries administrative fines. | S1 |
| 2 | The VSDC route is the one RRA offers to taxpayers with their own invoicing system. Application is by email with a business registration certificate, RSSB and RRA tax clearance certificates, product brochure, warranty statement, physical address, user manual, installation guide and programming/configuration manual; RRA then issues a certificate allowing integration. Certification mailbox: `cis_sdc_certification@rra.gov.rw` (the `cis_sde_` spelling seen in a third-party page is wrong). | S1 |
| 3 | Documents to follow: "CIS4VSDC technical specification", "VSDC Technical Specification", and an Excel checkpoints sheet. The checkpoints sheet itself was not downloaded. | S1 |
| 4 | EBM 2.1 is the current system generation (Windows PC/tablet, Android, online EBM, VSDC). | S1, S2 |
| 5 | A VSDC is a local web service (WAR on Tomcat/Jetty/etc., REST + JSON, Windows 10+/Linux) deployed by the taxpayer after approval. The CIS calls it on `localhost`; the VSDC talks to the RRA EBM 2.1 API server. Production and Test VSDC environments exist. | S2 §1.2, §2 |
| 6 | Device initialisation uses TIN, branch id (`bhfId`, 2 chars) and device serial (`dvcSrlNo`) at `/initializer/selectInitInfo`. | S2 §2.3 |
| 7 | **Offline rule:** "If there is no internet connection for 24 hours after VSDC issues a receipt signature and an internal data, VSDC stops issuing a receipt number." | S2 §2.2 item 4 |
| 8 | **CIS must not print a receipt before the CIS-VSDC data flow completes: "it shall be impossible to issue receipt if the CIS did not receive any response from the VSDC."** | S3 §10 |
| 9 | **CIS must not issue a receipt for goods when stock is less than the requested quantity** (services excepted); CIS must provide closing stock for a given date. | S3 §7.30-7.31 |
| 10 | A transaction can only be corrected by cancelling the original; each cancellation must reference the original receipt number; an original can be cancelled only once. Only one original receipt is printed; reprints carry a COPY watermark. | S3 §7.17-7.18 |
| 11 | Receipt labels: NS, NR (normal sale/refund), CS, CR (copy), TS, TR (training), PS (proforma). Training/proforma carry no digital signature. | S3 §5 |
| 12 | Tax rates are labelled A-D (A-EX exempt, B 18.00%, C, D). Every tax rate programmed with value > 0 is printed on every receipt. | S2 §4.1, S3 §7.21-7.23 |
| 13 | The VSDC response data printed on the receipt: SDC information, date/time, SDC ID, receipt counter `A/B RT`, internal data and signature in groups of 4 characters, and a QR code (`date#time#sdc#receiptNo#internalData#signature`). RRA logo on every receipt. | S3 §7.24-7.29 |
| 14 | Sales save request (`/trnsSales/saveSales`) carries TIN, branch id, invoice number, original invoice number, customer TIN (optional), purchase code `prcOrdCd` (mandatory for business customers, optional for individuals; added in v1.0.5), sales type, receipt type (S sale / R refund), payment type, status, confirmation date, sale date, item count, taxable amounts and rates A-D, and item lines. | S2 §3.3.6.1 |
| 15 | Payment codes: 01 cash, 02 credit, 03 cash/credit, 04 bank cheque, 05 debit/credit card, 06 mobile money, 07 other. Transaction progress: 01 waiting, 02 approved, 03 cancel requested, 04 cancelled, 05 refunded, 06 transferred. | S2 §4.10-4.11 |
| 16 | Purchase Code (since May 2023): a business buyer obtains a code (MyRRA or `*800#`) and gives it to the seller, who needs it to generate the buyer's EBM invoice. | S1 |
| 17 | The VSDC also exchanges item registration, stock in/out, purchase and import data with RRA (§3.3.4-3.3.8). | S2 TOC |

## Design consequences (these change the concept)
1. **Offline fiscal limit is at most 24 h, and the CIS cannot print a normal receipt without a VSDC response.** The VSDC runs locally, so a till can still obtain receipts while the *store's internet* is down, up to the 24 h window. But if the local VSDC is unreachable, a normal fiscal receipt cannot be issued at all. The 72 h POS availability target therefore means 72 h of local operation, not 72 h of fiscal receipts. The UI must show the remaining fiscal window and the consequences (decision needed on trading rules after expiry; see Q1).
2. **Stock cannot go negative for goods** (S3 §7.30). The offline "two tills sell the last unit" scenario must be resolved at the till or store level before a receipt is issued, not by reconciliation afterwards. Reconciliation can only detect drift; it cannot repair an already issued receipt. Slice 1 therefore needs a store-local stock authority (the store server holds the live ledger; tills reserve against it) and a till-local conservative fallback. See ADR on stock authority.
3. A VSDC instance is part of the on-prem install (Docker/JRE sidecar). `FiscalProvider` must hide this.
4. Refunds are cancellations referencing the original; the domain model already uses compensating transactions.
5. Receipt layout needs the fields in fact 13 and the labels in fact 11; copies are watermarked.

## Still unverified / open
1. Whether the unread parts of S2 and S3 (full sales/stock/item field lists, remaining CIS sections, the checkpoints Excel sheet) add requirements. They must be read before the FiscalProvider contract is final.
2. The EBM 2.1 and VSDC API server addresses and request forms are blank in the PDF (images/links); how the Test VSDC and sandbox are obtained must be confirmed with RRA.
3. Whether a Mercanta VSDC integration can be certified once at vendor level and reused by customers, or each taxpayer must apply (S1 describes a taxpayer-side application). Decision taken: pursue vendor certification; to be confirmed with RRA in writing.
4. Whether sale receipts are allowed to be issued while the VSDC's own link to RRA is down within the 24 h window (S2 suggests yes) and exact behaviour at expiry.
5. Whether a regulatory change has superseded the 2018 CIS spec or the 2022 VSDC doc (S1 cites a 2023 law; no newer technical document was found).
6. Stock reporting to RRA: whether stock movements must be pushed per transaction or in batches (S2 §3.3.8 not yet read in detail).
7. Data retention and audit-interface requirements beyond S3 §7.26.

## Decisions requested from the product owner
- **Q1.** What should the till do when the fiscal window expires (>= 24 h without VSDC-to-RRA connectivity)? Options: block sales; allow training-labelled non-fiscal tickets (not valid invoices); allow only a documented manual fallback. Default assumption in the ADR: block normal sales and show a prominent warning from hour 20.

## Slice 3 note
Implemented against a mock only (ADR 014). New open question: may a provisional, clearly non-fiscal ticket be handed to the customer when the VSDC cannot answer at the moment of sale, with the fiscal receipt issued afterwards inside the 24 h window? S3 §10 reads as "no". Needs RRA's written answer before any real deployment.
