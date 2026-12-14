import { indexRoute } from "../shared/embedding-config.ts";
import { localUiRequest, readConfig } from "./mcp-routes.mjs";
import { DocumentProblem } from "./knowledge-extraction.mjs";
import { configuredEmbedding } from "./knowledge-embeddings.mjs";

const newEmbeddingActions = new Set([
  "/connection", "/verify", "/estimate", "/generate-embedding",
  "/repair-embedding", "/batch-embedding-plan", "/batch-embedding-start", "/quote",
]);

export function indexRoutes(service, embeddingAssignment, resolveEmbedding = configuredEmbedding) {
  return async (req, path, reply) => {
    if (path !== indexRoute && !path.startsWith(indexRoute + "/")) return false;
    try {
      if (!localUiRequest(req, "knowledge"))
        throw new DocumentProblem(
          "Use the local Knowledge Base interface.",
          403,
        );
      const action = path.slice(indexRoute.length);
      if (req.method === "GET" && !action) reply(200, service.status());
      else if (req.method === "POST") {
        const b = await readConfig(req);
        const newWork = newEmbeddingActions.has(action)
          && !(action === "/batch-embedding-start" && b.retryJob);
        if (embeddingAssignment && newWork) {
          const { model } = await resolveEmbedding(embeddingAssignment());
          if (b.model !== undefined && b.model !== model)
            throw new DocumentProblem("The embedding assignment changed. Refresh AI Configuration before starting new work.", 409);
          b.model = model;
        }
        let r;
        switch (action) {
          case "/discover":
            r = { models: await service.discover(embeddingAssignment?.()?.providerId) };
            break;
          case "/connection":
            r = await service.connection(b.strategy, b.model);
            break;
          case "/verify":
            if (b.confirm !== true)
              throw new DocumentProblem(
                "Explicit connectivity test required.",
                400,
              );
            r = await service.verify(b.model);
            break;
          case "/estimate":
            r = service.plan(b.strategy, b.batches, b.model);
            break;
          case "/inspect-embedding":
            r = service.inspectEmbedding(b.batch, b.chunk, b.model);
            break;
          case "/inspect-embeddings":
            r = await service.inspectEmbeddings(b.batch, b.chunks, b.model, b.includeVector === true);
            break;
          case "/generate-embedding":
            if (b.confirm !== true) throw new DocumentProblem("Explicit embedding generation confirmation required.", 400);
            r = await service.generateEmbedding(b.batch, b.chunk, b.model);
            break;
          case "/repair-embedding":
            if(b.confirm!==true)throw new DocumentProblem('Explicit invalid-cache repair confirmation required.',400);
            r=await service.repairEmbedding(b.batch,b.chunk,b.model);
            break;
          case "/batch-embedding-plan":
            r = await service.batchPlan(b.batch, b.model);
            break;
          case "/batch-embedding-status":
            r = { job: service.embeddingBatchStatus(b.batch, b.model) };
            break;
          case "/batch-embedding-start":
            if (b.confirm !== true) throw new DocumentProblem("Explicit batch embedding confirmation required.", 400);
            r = service.startEmbeddingBatch(b.batch, b.model, b.retryJob);
            break;
          case "/quote":
            r = await service.quote(b.strategy, b.batches, b.model);
            break;
          case "/confirm":
            if (b.confirm !== true)
              throw new DocumentProblem("Confirm the indexing estimate.", 400);
            r = service.confirm(b.ticket, embeddingAssignment && (await resolveEmbedding(embeddingAssignment())).model);
            break;
          case "/reconcile":
            if (b.confirm !== true) throw new DocumentProblem("Confirm cache-only index reconciliation and obsolete point cleanup.", 400);
            r = await service.reconcile({documents:b.documents,strategy:b.strategy});
            break;
          case "/sync-reconcile":
            if (b.confirm !== true) throw new DocumentProblem("Explicit synchronization confirmation required.", 400);
            if (!service.queueApprovalReconciliation) throw new DocumentProblem("Approval synchronization is unavailable.", 503);
            r = service.queueApprovalReconciliation();
            break;
          case "/cleanup":
            if (b.confirm !== true)
              throw new DocumentProblem(
                "Explicit cleanup confirmation required.",
                400,
              );
            r = await service.cleanup({documents:b.documents,strategy:b.strategy});
            break;
          default:
            throw new DocumentProblem("Unknown indexing action.", 404);
        }
        reply(action === "/confirm" ? 202 : 200, r);
      } else throw new DocumentProblem("Indexing route unavailable.", 405);
    } catch (e) {
      reply(
        e instanceof DocumentProblem
          ? e.status
          : Number.isInteger(e.status)
            ? e.status
            : 503,
        {
          error:
            e instanceof DocumentProblem
              ? e.message
              : "Index service unavailable. Check the local backend and provider connection.",
        },
      );
    }
    return true;
  };
}
