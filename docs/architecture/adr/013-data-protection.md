# ADR 013: Data protection (Rwanda Law No. 058/2021)
Status: Accepted, requires legal review (I have not verified the law's text)
## Decision
Minimal personal data: loyalty customers need name + phone only; no personal data on sale lines except an optional customer id. Explicit, timestamped consent records for loyalty and marketing (separate purposes). Per-category retention periods, configurable, enforced by a scheduled job (financial and fiscal records keep legal retention). Subject access/export and erasure (anonymisation where ledgers must remain) from the back office. Cashier PINs stored hashed; PII encrypted at rest at the disk layer, backups encrypted. Audit log of every access to customer records.
## Open
Legal confirmation of retention periods, cross-border transfer rules for backups, and registration duties.
