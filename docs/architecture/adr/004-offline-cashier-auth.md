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
