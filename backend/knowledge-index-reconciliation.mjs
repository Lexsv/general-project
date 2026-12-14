import { identity } from "./knowledge-embedding-service.mjs";
import { collectionForEmbedding, selectModel, vectorValid } from "./knowledge-embeddings.mjs";
import { samePayload, splitPages } from "./knowledge-vector-store.mjs";
import { sha } from "./knowledge-chunk-integrity.mjs";
import { DocumentProblem } from "./knowledge-extraction.mjs";
import { rememberVectorPoints } from "./knowledge-vector-cleanup.mjs";

const problem = (message) => new DocumentProblem(message, 409);

// Explicit, cache-only repair. Manifest rows are durable operation intents;
// verified=1 is a per-point receipt, published only after remote verification.
// No provider or background worker is involved.
export async function reconcileIndexJob(
  { db, chunks, getStore, pointPayload, finalizations = new Map() },
  id,
) {
  const sql = (s) => db.prepare(s);
  const tx = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  const job = sql("SELECT * FROM kb_index_jobs WHERE id=?").get(id);
  const profile = selectModel(job.model);
  let batch,
    signature,
    known,
    claimed = false;
  const rows = () =>
    sql(`SELECT c.chunk_id,c.content_hash,c.payload,a.state FROM knowledge_chunks c
    LEFT JOIN knowledge_chunk_approval a USING(chunk_id) WHERE c.batch_id=? ORDER BY c.chunk_id`).all(
      job.batch_id,
    );
  function snapshot() {
    const b = chunks.approvedBatch(job.batch_id, { allowEmpty: true });
    if (
      b.document_id !== job.document_id ||
      b.strategy !== job.strategy ||
      b.source_hash !== job.source_hash ||
      job.dimensions !== profile.dimensions ||
      job.collection !== collectionForEmbedding(b.strategy,profile) ||
      sql(
        "SELECT processing_status FROM knowledge_documents WHERE document_id=?",
      ).get(b.document_id)?.processing_status !== "Ready"
    )
      throw problem(
        "Index ownership or embedding space changed. Review before reconciliation.",
      );
    const all = rows();
    for (const row of all) {
      let c;
      try {
        c = JSON.parse(row.payload);
      } catch {
        throw problem("Chunk payload is invalid.");
      }
      if (
        !["APPROVED", "EXCLUDED", "PENDING_APPROVAL"].includes(row.state) ||
        c.chunk_id !== row.chunk_id ||
        c.batch_id !== b.batch_id ||
        c.document_id !== b.document_id ||
        c.chunking_strategy !== b.strategy ||
        c.content_hash !== row.content_hash ||
        typeof c.text !== "string" ||
        sha(c.text) !== row.content_hash
      )
        throw problem("Chunk integrity or approval state is invalid.");
    }
    return {
      batch: b,
      all,
      signature: JSON.stringify([
        b.document_id,
        b.strategy,
        b.source_hash,
        all,
      ]),
    };
  }
  function assertCurrent() {
    const current = sql("SELECT owner FROM kb_index_jobs WHERE id=?").get(id);
    if (current?.owner !== process.pid || snapshot().signature !== signature)
      throw problem(
        "Chunk approval or content changed during reconciliation. Retry with the current selection.",
      );
  }
  function summary(error = null, publishing = false) {
    // Count only current approvals. Unapproved intents remain for safe retries.
    const expected = sql(
      "SELECT count(*) n FROM knowledge_chunks c JOIN knowledge_chunk_approval a USING(chunk_id) WHERE c.batch_id=? AND a.state='APPROVED'",
    ).get(job.batch_id).n;
    const verified =
      sql(`SELECT count(*) n FROM kb_index_manifest m JOIN knowledge_chunks c ON c.chunk_id=m.point AND c.batch_id=?
      JOIN knowledge_chunk_approval a USING(chunk_id) WHERE m.job=? AND m.verified=1 AND a.state='APPROVED'`).get(
        job.batch_id,
        id,
      ).n;
    sql(
      "UPDATE kb_index_jobs SET expected=?,verified=?,uploaded=?,status=?,error=? WHERE id=?",
    ).run(
      expected,
      verified,
      verified,
      !publishing || error || verified !== expected
        ? "Partially Indexed"
        : "Indexed",
      error,
      id,
    );
    return { expected, verified };
  }
  try {
    tx(() => {
      if (job.owner || job.cleanup || job.status === "Outdated")
        throw problem("Index job is busy or retired.");
      const snap = snapshot();
      batch = snap.batch;
      signature = snap.signature;
      if (
        sql(
          "UPDATE kb_index_jobs SET owner=? WHERE id=? AND owner IS NULL",
        ).run(process.pid, id).changes !== 1
      )
        throw problem("Index job is busy.");
      for (const c of batch.chunks) {
        const key = identity(profile, c.content_hash),
          prior = sql(
            "SELECT identity FROM kb_index_manifest WHERE job=? AND point=?",
          ).get(id, c.chunk_id);
        if (prior && prior.identity !== key)
          throw problem(
            "Manifest identity changed. Review before reconciliation.",
          );
        sql(
          "INSERT OR IGNORE INTO kb_index_manifest(job,point,identity) VALUES(?,?,?)",
        ).run(id, c.chunk_id, key);
      }
      sql(`UPDATE kb_index_manifest SET verified=0 WHERE job=? AND point NOT IN
        (SELECT c.chunk_id FROM knowledge_chunks c JOIN knowledge_chunk_approval a USING(chunk_id) WHERE c.batch_id=? AND a.state='APPROVED')`).run(
        id,
        job.batch_id,
      );
      summary(
        "Reconciliation is in progress; completion has not been recorded.",
      );
      known = [
        ...new Set([
          ...snap.all.map((row) => row.chunk_id),
          ...sql("SELECT point FROM kb_index_manifest WHERE job=?")
            .all(id)
            .map((row) => row.point),
        ]),
      ];
      rememberVectorPoints(db, job, known);
    });
    claimed = true;
    const store = getStore();
    try {
      await store.collection(job.collection, profile);
    } catch (error) {
      if (error.status === 409)
        sql("UPDATE kb_index_manifest SET verified=0 WHERE job=?").run(id);
      throw error;
    }
    const desired = new Map(
      batch.chunks.map((c) => [
        c.chunk_id,
        {
          id: c.chunk_id,
          payload: pointPayload(c, batch, profile, job.created_at),
        },
      ]),
    );
    const all = rows(),
      local = new Map(all.map((r) => [r.chunk_id, JSON.parse(r.payload)]));
    const physical = new Map();
    for (const page of splitPages(known))
      for (const p of await store.get(job.collection, page, true))
        physical.set(p.id, p);
    assertCurrent();
    const owner = {
      document_id: job.document_id,
      batch_id: job.batch_id,
      chunking_strategy: job.strategy,
      source_hash: job.source_hash,
      embedding_provider: profile.provider,
      embedding_model: profile.model,
    };
    const valid = (point, expected) =>
      point &&
      samePayload(expected.payload, point.payload) &&
      vectorValid(point.vector, profile.dimensions);
    const cached = (key) => {
      const bytes = sql(
        "SELECT vector FROM kb_embedding_cache WHERE identity=?",
      ).get(key)?.vector;
      if (!bytes || bytes.byteLength !== profile.dimensions * 4) return null;
      const v = Array.from(new Float32Array(Uint8Array.from(bytes).buffer));
      return vectorValid(v, profile.dimensions) ? v : null;
    };
    // Demote observed missing/invalid points before any fallible remote mutation.
    for (const [point, expected] of desired)
      if (!valid(physical.get(point), expected))
        sql(
          "UPDATE kb_index_manifest SET verified=0 WHERE job=? AND point=?",
        ).run(id, point);
    for (const point of physical.values()) {
      if (!samePayload(owner, point.payload))
        throw problem(
          "Point ownership mismatch. Reconciliation requires review.",
        );
      // Retain a valid vector before deleting an excluded point, if cache is absent.
      const c = local.get(point.id),
        expected = c && {
          payload: pointPayload(c, batch, profile, job.created_at),
        };
      if (expected && valid(point, expected)) {
        const key = identity(profile, c.content_hash);
        if (!cached(key))
          sql("INSERT OR REPLACE INTO kb_embedding_cache VALUES(?,?)").run(
            key,
            Buffer.from(Float32Array.from(point.vector).buffer),
          );
      }
    }
    const obsolete = known.filter((point) => !desired.has(point));
    tx(() => {
      assertCurrent();
      for (const point of obsolete)
        if (local.has(point))
          sql(
            "INSERT OR IGNORE INTO kb_index_manifest(job,point,identity) VALUES(?,?,?)",
          ).run(id, point, identity(profile, local.get(point).content_hash));
    });
    if (obsolete.length) {
      assertCurrent();
      await store.removeOwned(job.collection, obsolete, owner);
    }
    for (const page of splitPages(
      [...desired.values()].filter((p) => !valid(physical.get(p.id), p)),
    )) {
      const restore = [];
      for (const point of page) {
        const vector = cached(identity(profile, point.payload.content_hash));
        if (vector) restore.push({ ...point, vector });
      }
      if (restore.length) {
        assertCurrent();
        await store.put(job.collection, restore);
      }
    }
    const verified = new Set();
    for (const page of splitPages([...desired.values()])) {
      const found = new Map(
        (
          await store.get(
            job.collection,
            page.map((p) => p.id),
            true,
          )
        ).map((p) => [p.id, p]),
      );
      for (const expected of page)
        if (valid(found.get(expected.id), expected)) verified.add(expected.id);
    }
    const physicalCount = await store.countBatch(job.collection, job.batch_id);
    const error =
      physicalCount !== verified.size
        ? "Unmanaged or invalid batch points remain. Review ownership and retry reconciliation."
        : verified.size !== desired.size
          ? "Approved chunks are missing valid cached embeddings. Explicitly generate embeddings, then reconcile again."
          : null;
    return tx(() => {
      assertCurrent();
      sql("UPDATE kb_index_manifest SET verified=0 WHERE job=?").run(id);
      for (const point of verified)
        sql(
          "UPDATE kb_index_manifest SET verified=1 WHERE job=? AND point=?",
        ).run(id, point);
      for (const point of obsolete)
        sql("DELETE FROM kb_index_manifest WHERE job=? AND point=?").run(
          id,
          point,
        );
      const counts = summary(error, true);
      sql(
        "UPDATE kb_index_jobs SET owner=NULL,indexed_at=coalesce(indexed_at,?) WHERE id=?",
      ).run(new Date().toISOString(), id);
      return { job: id, complete: !error, ...counts, error };
    });
  } catch (error) {
    if (claimed) {
      const finalize = () =>
        tx(() => {
          if (
            sql("SELECT owner FROM kb_index_jobs WHERE id=?").get(id)?.owner !==
            process.pid
          )
            throw problem(
              "Reconciliation ownership changed before finalization.",
            );
          // A concurrent change must never publish the newly observed remote state.
          summary(
            error instanceof DocumentProblem
              ? error.message
              : "Reconciliation interrupted. Retry the same scope; no provider request was made.",
          );
          sql("UPDATE kb_index_jobs SET owner=NULL WHERE id=?").run(id);
        });
      // Register before attempting SQL. A transient write failure must not lose
      // this completed operation's release recipe while its process stays alive.
      finalizations.set(id, finalize);
      try {
        finalize();
        finalizations.delete(id);
      } catch {
        throw new DocumentProblem(
          "Reconciliation stopped; SQLite finalization is pending. Restore database writability and retry reconciliation.",
          503,
        );
      }
    }
    throw error instanceof DocumentProblem
      ? error
      : new DocumentProblem(
          "Reconciliation interrupted. Retry the same scope; no provider request was made.",
          503,
        );
  }
}
