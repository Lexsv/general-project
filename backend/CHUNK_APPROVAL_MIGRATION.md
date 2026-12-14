# Chunk approval migration and recovery

Before the normal backend first enables individual chunk approvals, startup makes a SQLite online backup and a separate dry-run copy in `data/backups/`. Both files are private runtime data and must not be committed. The preflight checks database integrity, active jobs and cleanup, indexed manifests and chunk identities, applies the migration twice to the copy, and verifies the existing record counts. A failed check stops startup without migrating the source database.

For legacy data, chunks in active, integrity-passed, explicitly batch-approved batches belonging to ready documents become `APPROVED`; other chunks become `PENDING_APPROVAL`. Existing per-chunk decisions are retained. New chunks default to `PENDING_APPROVAL`. Explicit individual choices are not overwritten by subsequent legacy batch approval. SQLite remains authoritative; the migration and approval actions do not change Qdrant points or generate embeddings.

Keep the verified backup in a secure location. If recovery is required, stop the backend and preserve the current database and its WAL/SHM files before deciding how to restore the verified backup. Restore using a SQLite-aware procedure, verify integrity and reconcile the index before restarting. Restoring an older database can discard later changes and should be performed only with explicit authorization.

Retrieval revalidates approval and manifest identity at the transport dispatch boundary. A request already dispatched cannot be recalled. Approval changes do not physically synchronize Qdrant; adding newly approved chunks to an existing index may require a future reconciliation operation.
