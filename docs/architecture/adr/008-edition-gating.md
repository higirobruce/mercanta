# ADR 008: Edition gating
Status: Accepted
## Decision
A signed licence file (Ed25519, vendor key pair; public key embedded) carries customer, installation id, edition (Starter/Professional/Enterprise), feature flags, limits (tills, branches), and expiry with a grace period. The API and clients read effective flags from one `LicenseService`; every gated module checks a named feature flag, never the edition name. Expired licences degrade to read-only back office but never block checkout or data export.
## Consequences
Offline-verifiable licensing; tamper resistance is moderate by design. Flags exist from Slice 0 even if only a few are used.
