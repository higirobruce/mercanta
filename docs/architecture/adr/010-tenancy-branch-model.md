# ADR 010: Tenancy and branch model
Status: Accepted
## Decision
Hierarchy: Installation -> Tenant -> Company -> Branch -> Location (warehouse, shop floor, kitchen) -> Till. First install = one tenant, one company, one branch. Every operational table carries `tenant_id`, `company_id`, `branch_id`, `location_id` (nullable only where meaningless). Isolation is by one database per installation (on-prem) with `tenant_id` filters enforced in a Prisma extension and PostgreSQL row-level security as a second guard. Hosted multi-tenant SaaS is out of scope (licensing decision: per-installation).
