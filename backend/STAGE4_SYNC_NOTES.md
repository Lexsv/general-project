# Stage 4 synchronization (disabled in normal runtime)

Approval state in SQLite remains authoritative. The optional worker is not enabled by normal backend startup; do not activate it or reconcile production without explicit acceptance.

A durable per-chunk revision advances in the same transaction as approval and batch eligibility changes. The SQLite outbox identifies the desired revision; the worker rereads SQLite before dispatch and after Qdrant confirms the operation. Qdrant payloads contain the revision for comparison. Valid vectors are preserved in the existing cache before deleting owned points, and restored without generating embeddings. Failed work stays in the outbox with bounded exponential retry delays.

The optional worker schedules a startup sweep and recurring sweeps even with an empty queue. `approvalSyncOptions.reconcileIntervalMs` configures the interval; the default is 300,000 ms (five minutes). The schedule and outbox are durable, and the scan does not overlap itself or overwrite in-progress intent. A status can be verified only after a completed sweep and an empty outbox; `last_reconciled_at` gives the time of the last completed sweep.

SQLite and Qdrant do not share a transaction and Qdrant does not fence delayed writes by revision. An old remote write can arrive after a newer operation and temporarily recreate or remove a point. Periodic reconciliation repairs owned active chunks after delayed operations finish and Qdrant is available; it is eventual consistency, not an immediate consistency guarantee. The authoritative SQLite retrieval guard continues to reject excluded or pending chunks during this interval. A missing eligible point can temporarily reduce recall. A successful past sweep is not proof that no delayed request can subsequently change Qdrant. Reconciliation and retries may take longer than the configured interval while Qdrant is unavailable or a backlog is processing.

The scan operates on known active SQLite chunks and checks point ownership before changing Qdrant. It does not scan and delete arbitrary orphan points outside the managed SQLite scope. Production Qdrant was not reconciled or modified during this work.
