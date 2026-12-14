import { QdrantClient, QdrantClientConfigError, QdrantClientTimeoutError, QdrantClientUnexpectedResponseError, QdrantClientResourceExhaustedError } from "@qdrant/js-client-rest";
import { DocumentProblem } from "./knowledge-extraction.mjs";
import { vectorValid } from "./knowledge-embeddings.mjs";
import { qdrantConnection, RuntimeConfigError } from './runtime-config.mjs';
import { IndependentRetrievalFailure, recognizedNetworkFailure } from './knowledge-retrieval-failure.mjs';
export const splitPages = (a, n = 64) =>
  Array.from({ length: Math.ceil(a.length / n) }, (_, i) =>
    a.slice(i * n, (i + 1) * n),
  );
const fail = (msg, status = 503) => new DocumentProblem(msg, status);
export function samePayload(expected, actual) {
  return Object.entries(expected).every(
    ([k, v]) => JSON.stringify(actual?.[k]) === JSON.stringify(v),
  );
}
/** VectorStore boundary for local Qdrant. Management never drops or recreates a collection. */
/** @implements {import("./knowledge-vector-contracts.ts").VectorStore} */
export class QdrantVectorStore {
  constructor(client) {
    this.client = client;
  }
  static configured() {
    let connection;
    try { connection=qdrantConnection(); } catch(error) {
      if (error instanceof RuntimeConfigError) throw new IndependentRetrievalFailure(error.message,503);
      throw error;
    }
    return new QdrantVectorStore(
      new QdrantClient({
        url: connection.url,
        headers: { "api-key": connection.apiKey },
        checkCompatibility: false,
        timeout: 12000,
      }),
    );
  }
  async safe(fn) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof DocumentProblem) throw e;
      // The SDK's generated HTTP errors expose this response contract. Status
      // alone is deliberately insufficient (e.g. a local SQLite error).
      const httpResponse = e instanceof Error && Number.isInteger(e.status) && e.status >= 400 && e.status <= 599 &&
        e.headers instanceof Headers && typeof e.url === 'string' && typeof e.getActualType === 'function';
      const independent = recognizedNetworkFailure(e) || httpResponse ||
        e instanceof QdrantClientTimeoutError || e instanceof QdrantClientConfigError ||
        e instanceof QdrantClientUnexpectedResponseError || e instanceof QdrantClientResourceExhaustedError;
      const Problem = independent ? IndependentRetrievalFailure : DocumentProblem;
      throw new Problem(
        "Qdrant request failed" +
          (Number.isInteger(e.status) ? " (HTTP " + e.status + ")" : "") +
          ". Check local service and authentication.",
        503,
      );
    }
  }
  async collection(name, profile, create = false, allowMissing = false) {
    return this.safe(async () => {
      const existence = await this.client.collectionExists(name);
      if (typeof existence?.exists !== 'boolean')
        throw new IndependentRetrievalFailure('Invalid Qdrant collection-existence response.',502);
      if (!existence.exists) {
        if (allowMissing && !create) return null;
        if (!create)
          throw new IndependentRetrievalFailure(
            "Collection is missing. Initialize the local collections.",
            409,
          );
        try {
          await this.client.createCollection(name, {
            vectors: { size: profile.dimensions, distance: "Cosine" },
            metadata: {
              embedding_provider: profile.provider,
              embedding_model: profile.model,
              embedding_dimensions: profile.dimensions,
            },
          });
        } catch (e) {
          if (e.status !== 409) throw e;
        }
      }
      const info = await this.client.getCollection(name);
      const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
      if (!object(info) || !object(info.config) || !object(info.config.params) ||
          !object(info.config.params.vectors))
        throw new IndependentRetrievalFailure('Invalid Qdrant collection-information response.',502);
      const v = info.config.params.vectors, m = info.config.metadata;
      if (!Number.isSafeInteger(v.size) || v.size <= 0 || typeof v.distance !== 'string')
        throw new IndependentRetrievalFailure('Invalid Qdrant collection-information response.',502);
      if (
        !object(m) || typeof m.embedding_provider !== 'string' || typeof m.embedding_model !== 'string' ||
        !Number.isSafeInteger(m.embedding_dimensions) || m.embedding_dimensions <= 0 ||
        v.size !== profile.dimensions ||
        v?.distance !== "Cosine" ||
        m?.embedding_provider !== profile.provider ||
        m?.embedding_model !== profile.model ||
        m?.embedding_dimensions !== profile.dimensions
      )
        throw new IndependentRetrievalFailure(
          "Collection embedding space is incompatible. Explicit model migration and reindexing are required.",
          409,
        );
      return {
        name,
        model: m.embedding_model,
        dimensions: v.size,
        distance: v.distance,
        points: info.points_count,
        status: info.status,
      };
    });
  }
  async search(name, vector, batches, limit, threshold, documentIds) {
    return this.safe(async () => {
      const response = await this.client.query(name, {
        query: vector, limit, filter: {must:[{key:"batch_id",match:{any:batches}}, {key:"document_id",match:{any:documentIds}}]},
        with_payload: false, with_vector: false,
        ...(threshold === null ? {} : {score_threshold:threshold}),
      });
      if (!Array.isArray(response?.points))
        throw new IndependentRetrievalFailure("Invalid Qdrant search response.",502);
      return response.points;
    });
  }

  async get(name, ids, vectors = false) {
    return this.safe(() =>
      this.client.retrieve(name, {
        ids,
        with_payload: true,
        with_vector: vectors,
      }),
    );
  }
  async put(name, points) {
    return this.safe(() => this.client.upsert(name, { wait: true, points }));
  }
  async countBatch(name, batch) {
    return this.safe(
      async () =>
        (
          await this.client.count(name, {
            exact: true,
            filter: { must: [{ key: "batch_id", match: { value: batch } }] },
          })
        ).count,
    );
  }
  async verify(name, points, profile, batch) {
    for (const page of splitPages(points)) {
      const rows = await this.get(
          name,
          page.map((p) => p.id),
          true,
        ),
        byId = new Map(rows.map((p) => [p.id, p]));
      for (const p of page) {
        const r = byId.get(p.id);
        if (
          !r ||
          !samePayload(p.payload, r.payload) ||
          !vectorValid(r.vector, profile.dimensions)
        )
          throw fail(
            "Stored point identity, payload or vector verification failed.",
            409,
          );
      }
    }
    if ((await this.countBatch(name, batch)) !== points.length)
      throw fail("Qdrant batch count differs from the SQLite manifest.", 409);
  }
  async removeOwned(name, ids, owner) {
    for (const page of splitPages(ids)) {
      const rows = await this.get(name, page);
      if (rows.some((p) => !samePayload(owner, p.payload)))
        throw fail("Point ownership mismatch. Cleanup requires review.", 409);
      if (rows.length)
        await this.safe(() =>
          this.client.delete(name, {
            wait: true,
            filter: {
              must: [
                { has_id: rows.map((p) => p.id) },
                ...Object.entries(owner).map(([key, value]) => ({
                  key,
                  match: { value },
                })),
              ],
            },
          }),
        );
      if ((await this.get(name, page)).length)
        throw fail("Point cleanup remains incomplete.");
    }
  }
}
