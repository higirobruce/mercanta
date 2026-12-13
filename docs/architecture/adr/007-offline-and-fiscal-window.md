# ADR 007: Offline window and fiscal window
Status: Accepted, pending answer to Q1 in fiscal-open-questions.md
## Context
Brief: configurable offline window, default 72 h. RRA VSDC spec (S2 §2.2): no internet for 24 h after a receipt signature stops receipt numbers. CIS spec (S3 §10): no receipt without a VSDC response; (S3 §7.30) no goods receipt when stock is short.
## Decision
Two separate clocks per terminal, both configurable, both shown in the UI:
1. Operational window (default 72 h): age of the cached catalogue/prices/credential bundle since last successful sync. Warnings at 50%, 80%; hard stop at 100% (manager override with audit, if configured).
2. Fiscal window (default 24 h, never configurable above what RRA allows): time since the VSDC last confirmed connectivity to RRA. Warning from hour 20; at expiry normal sales stop (default; Q1 may change this).
Cash works through both as far as the above allows. Mobile money and cards follow what each provider supports; offline they are disabled unless the provider supports deferred authorisation (none assumed).
## Consequences
Marketing must say "72 h local operation", not "72 h fiscal offline". Acceptance tests cover both clocks.
