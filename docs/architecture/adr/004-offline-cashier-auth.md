# ADR 004: Offline cashier authentication
Status: Accepted
## Context
Keycloak serves back-office SSO/RBAC; a till must keep working without reaching it.
## Options
1. Online-only login via Keycloak. 2. Cached tokens only. 3. Local credential verification with synced, hashed credentials and a signed permission snapshot.
## Decision
Option 3. Each cashier has a PIN and/or badge. The server stores a PIN hash (Argon2id, per-user salt); a per-terminal credential bundle (user id, Argon2id hash with its parameters, role permissions, max discount/void limits, `validUntil`) is signed by the server and cached in the till's encrypted local store. Offline login verifies the PIN locally against the cached hash; lockout after 5 failures (local counter persisted, 15-minute lock, manager override needs a manager PIN). Back-office users authenticate through Keycloak; tills authenticate to the API with a device certificate/token, not with the cashier identity.
Refresh: on every successful sync the bundle is refreshed. Stale behaviour: after `validUntil` (default = offline window, ADR 007) logins are refused except for a manager with a still-valid bundle; a warning appears from 80% of the window. Revocation: a revoked or changed credential takes effect at the till on the next sync; until then the stale credential still works, bounded by `validUntil`. Every sale records the cashier id and the bundle version, and the server flags sales made with a credential that was revoked before the sale was synced, for review (not rejected: the goods were sold).
## Consequences
Risk window equals the offline window; documented to customers. Terminal theft: local store is encrypted with a key held in the OS credential store; device tokens are revocable server-side.
## Revisit when
Hardware badge readers with secure elements are adopted.

## Slice 4 implementation notes (deviations and gaps)
- **scrypt instead of Argon2id** (Node built-in; no native dependency on the till). The PIN hash record carries its parameters, so it can be upgraded.
- The server signs the credential bundle with **Ed25519**; the till **pins the public key on first contact (TOFU)** and refuses a bundle signed by another key. Key rotation is therefore a manual re-enrolment; not designed yet. The local store is **not encrypted** yet (Tauri/OS credential store pending), so the pinned key and hashes are protected only by OS file permissions.
- Bundle `validUntil` = 72 h from issue. After that all logins are refused. The ADR's "manager with a still-valid bundle" exception is **not** implemented (it contradicts a shared validity date).
- Lockout (5 failures, 15 min) is persisted per user on the till. A manager override of a lockout is **not** built.
- Every sale/refund carries cashier id, till session id and bundle version. A sale whose cashier was revoked before the sale time is accepted and raises a `REVOKED_CREDENTIAL` exception.
- Refunds and cash-out require a supervisor/manager PIN (checked locally). Discount limits and voids are not built.
- Till sessions: open with float, cash in/out, close with counted cash. The server recomputes expected cash; a variance posts Dr/Cr 1010 against 5200 (cash over/short). A till whose claimed expected differs from the server's raises `EXPECTED_MISMATCH`.
- Back office: OIDC (Keycloak) JWT verification is implemented and tested against locally signed tokens only; it has **not been run against a real Keycloak**. The static dev key is disabled once OIDC is configured. There is no per-role permission matrix yet (any back-office role passes).
