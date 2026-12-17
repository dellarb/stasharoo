# Development status

This is an initial implementation, not a verified V1 release. The agreed specification remains authoritative and is not reduced to match current code.

Implemented in source: PBB-derived roles and member feature grants, native collection provisioning, scoped keys and explicit access grants, basic typed schema creation/addition, basic row CRUD/atomic batch and unique-key upsert, optional revisions, structured single-field filter/sort/page, audit/change feed, soft resource deletion and recovery, and initial UI. Esky manifest and standalone Compose are included.

Not verified: stock PocketBase 0.43.1 runtime startup, dynamic collection creation under transaction, security/authorization bypass tests, frontend compilation and Docker build, Esky activation and sleep/wake. Use synthetic data only.

Outstanding work: full schema mutation/preview, advanced querying/aggregates, full Excel/CSV/JSON imports and resource packages, comprehensive grid interaction, rollback and audit retention, bucket and attachment security/streaming/sharing, quotas, purge/reconciliation, account reassignment safeguards, full API/administration parity, and acceptance tests. This list is updated as features land.

No external service or non-stock PocketBase binary should be introduced without an architecture decision.
