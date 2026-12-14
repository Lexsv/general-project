import { localUiRequest } from "./mcp-routes.mjs";
import { ExperimentError, experimentId } from "./experiment-validation.mjs";
async function read(req) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (Buffer.byteLength(body) > 4 * 1024 * 1024)
      throw new ExperimentError(413, "Experiment document exceeds 4 MiB.");
  }
  try {
    const value = JSON.parse(body);
    let nodes = 0;
    const bounded = (v, depth = 0) => {
      if (depth > 30 || ++nodes > 100000) throw Error();
      if (v && typeof v === "object")
        Object.values(v).forEach((x) => bounded(x, depth + 1));
    };
    bounded(value);
    return value;
  } catch {
    throw new ExperimentError(400, "Invalid experiment JSON.");
  }
}
const fields = (v, keys) => {
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !keys.includes(k))
  )
    throw new ExperimentError(400, "Invalid experiment request.");
};
export function createExperimentRoutes(repo) {
  return async (req, path, reply) => {
    if (path !== "/api/experiments" && !path.startsWith("/api/experiments/"))
      return false;
    if (!localUiRequest(req, "experiments")) {
      reply(403, { error: "Local application request required." });
      return true;
    }
    try {
      const parts = path
          .slice("/api/experiments".length)
          .split("/")
          .filter(Boolean),
        [id, resource, runId] = parts;
      if (
        parts.length > 3 ||
        (id && !experimentId(id)) ||
        (runId && !experimentId(runId))
      )
        throw new ExperimentError(400, "Invalid experiment path.");
      if (path === "/api/experiments/config/strategies") {
        if (req.method === "GET") reply(200, repo.strategies());
        else if (req.method === "PUT") {
          const body = await read(req);
          fields(body, ["config", "previous"]);
          reply(200, repo.saveStrategy(body.config, body.previous));
        } else reply(405, {error: "Method not allowed."});
        return true;
      }
      if (req.method === "GET" && !resource) {
        reply(200, id ? repo.get(id) : repo.list());
        return true;
      }
      if (req.method === "POST" && !id) {
        const b = await read(req);
        fields(b, ["id", "name", "workspace"]);
        reply(201, repo.create(b.id, b.name, b.workspace));
        return true;
      }
      if (req.method === "POST" && id === "default" && !resource) {
        const b = await read(req);
        fields(b, ["workspace"]);
        reply(200, repo.ensureDefault(b.workspace));
        return true;
      }
      if (req.method === "PUT" && id && !resource) {
        const b = await read(req);
        fields(b, ["workspace", "expectedRevision"]);
        reply(200, repo.saveWorkspace(id, b.workspace, b.expectedRevision));
        return true;
      }
      if (req.method === "PUT" && resource === "runs" && runId) {
        const b = await read(req);
        fields(b, ["run", "expectedRevision"]);
        reply(200, repo.saveRun(id, runId, b.run, b.expectedRevision));
        return true;
      }
      if (req.method === "DELETE" && resource === "runs" && !runId) {
        const b = await read(req);
        fields(b, ["expectedRevisions"]);
        reply(200, repo.clearRuns(id, b.expectedRevisions));
        return true;
      }
      if (req.method === "DELETE" && resource === "runs" && runId) {
        const b = await read(req);
        fields(b, ["expectedRevision"]);
        reply(200, repo.deleteRun(id, runId, b.expectedRevision));
        return true;
      }
      reply(405, { error: "Method not allowed." });
    } catch (e) {
      if (e instanceof ExperimentError) reply(e.status, { error: e.message });
      else throw e;
    }
    return true;
  };
}
