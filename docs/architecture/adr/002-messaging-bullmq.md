# ADR 002: Redis + BullMQ, no RabbitMQ
Status: Accepted
## Context
Background jobs (fiscal submission retries, payment reconciliation, projections, exports) and few containers on-prem.
## Options
1. Redis + BullMQ. 2. RabbitMQ. 3. PostgreSQL-only queue (pg-boss / outbox polling).
## Decision
Option 1. Business events are written in the same PostgreSQL transaction to an `outbox_event` table (transactional outbox); a relay enqueues them into BullMQ. Redis is not a source of truth: losing Redis loses only queued work, which the relay re-creates from unpublished outbox rows. Jobs are idempotent.
## Consequences
Redis is already needed for caching/locks. Redis persistence (AOF) is enabled in the Compose file. No cross-service broker semantics; if multi-site replication arrives, revisit.
## Revisit when
A concrete need for multi-consumer fan-out across sites or durable streams appears (then an ADR for a broker).
