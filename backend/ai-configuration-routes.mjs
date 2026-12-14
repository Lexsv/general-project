import {
  aiComponentIds,
  aiConfigurationRoute,
  isAiComponentId,
  parseAiAssignments,
  parseAiModelAssignment,
} from "../shared/ai-configuration-contract.ts";
import { aiAssignmentProblem } from "../shared/ai-configuration-capabilities.ts";
import { AiConfigurationError } from "./ai-configuration-repository.mjs";
import { localUiRequest } from "./mcp-routes.mjs";

const methods = new Map([
  [aiConfigurationRoute, "GET"],
  [aiConfigurationRoute + "/draft", "PUT"],
  [aiConfigurationRoute + "/apply", "PUT"],
  [aiConfigurationRoute + "/restore", "POST"],
]);

const componentPath = /^\/components\/([a-zA-Z]+)(\/restore)?$/;

async function readChanges(req, assignmentField) {
  if (
    req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  )
    throw new AiConfigurationError(415, "Expected JSON.");
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 8192)
      throw new AiConfigurationError(
        413,
        "AI Configuration request is too large.",
      );
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new AiConfigurationError(400, "Invalid AI Configuration JSON.");
  }
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== (assignmentField ? 2 : 1) ||
    !Object.hasOwn(body, "expectedRevision") ||
    (assignmentField && !Object.hasOwn(body, assignmentField)) ||
    !Number.isSafeInteger(body.expectedRevision) ||
    body.expectedRevision < 1
  )
    throw new AiConfigurationError(400, "Invalid AI Configuration request.");
  return body;
}

export function createAiConfigurationRoutes(
  repository,
  { registry, discover },
) {
  async function validateAssignments(entries) {
    // Catalog discovery can verify local embedding dimensions with a fixed probe.
    const providers = new Set(entries.map(([, pair]) => pair.providerId));
    for (const id of providers) {
      if (id !== "openai" && discover) await discover(id);
    }
    for (const [id, assignment] of entries) {
      const problem = aiAssignmentProblem(registry, id, assignment);
      if (problem) throw new AiConfigurationError(422, problem, id);
    }
  }

  return async (req, path, reply) => {
    const component = path.startsWith(aiConfigurationRoute)
      ? componentPath.exec(path.slice(aiConfigurationRoute.length))
      : null;
    const method = component
      ? component[2]
        ? "POST"
        : "PUT"
      : methods.get(path);
    if (!method) return false;
    if (!localUiRequest(req, "ai-configuration")) {
      reply(403, { error: "Local application request required." });
      return true;
    }
    if (req.method !== method) {
      reply(405, { error: "Method not allowed." });
      return true;
    }
    try {
      if (method === "GET") {
        reply(200, repository.get());
        return true;
      }
      const restore = method === "POST";
      const id = component?.[1];
      if (component && !isAiComponentId(id))
        throw new AiConfigurationError(404, "AI component not found.");
      const body = await readChanges(
        req,
        restore ? null : component ? "assignment" : "assignments",
      );
      const { expectedRevision } = body;
      if (repository.get().revision !== expectedRevision)
        throw new AiConfigurationError(
          409,
          "AI Configuration changed. Reload it before saving.",
        );
      if (restore) {
        reply(
          200,
          component
            ? repository.restoreComponent(id, expectedRevision)
            : repository.restore(expectedRevision),
        );
        return true;
      }
      if (component) {
        const assignment = parseAiModelAssignment(body.assignment);
        if (!assignment)
          throw new AiConfigurationError(
            400,
            "Invalid AI model assignment.",
            id,
          );
        await validateAssignments([[id, assignment]]);
        reply(200, repository.applyComponent(id, assignment, expectedRevision));
        return true;
      }
      const assignments = parseAiAssignments(body.assignments);
      if (!assignments)
        throw new AiConfigurationError(
          400,
          "Invalid AI component assignments.",
        );
      await validateAssignments(
        aiComponentIds.map((id) => [id, assignments[id]]),
      );
      const save = path.endsWith("/draft")
        ? repository.saveDraft
        : repository.apply;
      reply(200, save(assignments, expectedRevision));
    } catch (error) {
      if (!(error instanceof AiConfigurationError)) throw error;
      reply(error.status, {
        error: error.message,
        ...(error.componentId && { componentId: error.componentId }),
      });
    }
    return true;
  };
}
