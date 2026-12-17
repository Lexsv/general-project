import { AdmissionDenied } from "./daily-admission.mjs";
import { localUiRequest } from "./mcp-routes.mjs";
import { input } from "./access.mjs";
import { periods, levels, components } from "../shared/monitoring.ts";
import { incidentStore } from "./monitoring-incidents.mjs";
import {
  infrastructureReader,
  observationWindow,
} from "./monitoring-infrastructure.mjs";
import {
  eventWindow,
  matchingEvents,
  selectContext,
} from "./monitoring-context.mjs";
import { analyzeMonitoring, BudgetExceeded } from "./monitoring-analysis.mjs";

export function monitoringRoutes({
  db,
  admission,
  snapshot,
  ollama,
  monitoring,
  activeAssignments,
  assignmentProblem,
  policyProvider,
  access,
}) {
  const infrastructure = infrastructureReader(monitoring);
  const incidents = incidentStore(db);
  let analyzing = false;
  return async (req, path, reply, signal) => {
    if (!path.startsWith("/api/monitoring/")) return false;
    const send = (code, data) => {
      reply(code, data);
      return true;
    };
    const current = () =>
      !signal.aborted && access.current(req)?.role === "ADMIN";
    if (!current() || !localUiRequest(req, "monitoring"))
      return send(403, { error: "Access denied." });
    const query = new URL(req.url, "http://localhost").searchParams;
    const invalid = () => send(400, { error: "Invalid monitoring filters." });
    const action = path.slice("/api/monitoring/".length);
    if (!["metrics", "logs", "detail", "analyze"].includes(action))
      return send(404, { error: "Not found." });
    if (req.method !== (action === "analyze" ? "POST" : "GET"))
      return send(405, { error: "Method not allowed." });
    const scope =
      action === "analyze" ? (query.get("scope") ?? "system") : action;
    if (
      action === "analyze" &&
      !["system", "error", "filtered"].includes(scope)
    )
      return invalid();
    const allowed = ["period"];
    if (action === "analyze") allowed.push("scope");
    if (scope === "error" || scope === "detail") allowed.push("eventId");
    if (scope === "filtered" || scope === "logs")
      allowed.push("component", "level", "search", "reference");
    if (scope === "logs") allowed.push("offset", "limit");
    if (scope !== "metrics" && scope !== "system") allowed.push("asOf");
    const search = query.get("search"),
      reference = query.get("reference"),
      eventId = query.get("eventId");
    if (
      (search !== null &&
        (!search.trim() || search.length > 80 || /[\p{Cc}]/u.test(search))) ||
      (reference !== null && !/^[a-f0-9]{1,12}$/.test(reference)) ||
      (["error", "detail"].includes(scope) && !/^[a-f0-9]{12}$/.test(eventId))
    )
      return invalid();
    if (
      [...query.keys()].some(
        (k) => !allowed.includes(k) || query.getAll(k).length !== 1,
      )
    )
      return invalid();
    const period = query.get("period") ?? "24h";
    if (!Object.hasOwn(periods, period)) return invalid();
    const number = (key, fallback) =>
      !query.has(key)
        ? fallback
        : /^(0|[1-9]\d{0,12})$/.test(query.get(key))
          ? Number(query.get(key))
          : NaN;
    const now = Date.now(),
      asOf = number("asOf", now);
    const offset = number("offset", 0),
      limit = number("limit", 25);
    const level = query.get("level"),
      component = query.get("component");
    if (
      !(
        asOf <= now &&
        asOf >= now - 3600000 &&
        offset <= 110000 &&
        limit >= 1 &&
        limit <= 100
      ) ||
      (level !== null && !levels.includes(level)) ||
      (component !== null && !components.includes(component))
    )
      return invalid();
    // The registry and GET share the same permission-checked, period-scoped reader.
    const read = async () => {
      if (!current()) throw Error("Access denied");
      const data = await snapshot(period, asOf);
      if (!current()) throw Error("Access denied");
      return data;
    };
    const filters = { level, component, search, reference };
    const select = async () =>
      selectContext(await read(), { scope, eventId, ...filters });
    const context = async (selected) => {
      const infra = await infrastructure({
        ...(selected.window ?? { service: null, start: asOf, end: asOf }),
        history: scope === "detail" || scope === "error",
      });
      if (!current()) throw Error("Access denied");
      return { ...selected, infrastructure: infra };
    };
    try {
      if (action === "detail") {
        const selected = await select();
        if (!selected) return send(404, { error: "Event unavailable." });
        const { event, related, truncated, infrastructure, metrics } =
          await context(selected);
        return send(200, {
          event,
          related,
          truncated,
          infrastructure,
          partial: metrics.partial,
          analysis: incidents.read(event, selected.legacy),
        });
      }
      if (action === "analyze") {
        if (!req.headers.origin)
          return send(403, { error: "Same-origin request required." });
        // Bind before the first await. Saved reports need no live provider.
        const config = structuredClone(activeAssignments().managerChat);
        const revision = ollama.revision;
        try {
          if (Object.keys(await input(req)).length) return invalid();
        } catch {
          return invalid();
        }
        // Revalidate visibility and severity before returning any stored report.
        const selected = await select();
        if (!selected) return send(404, { error: "Incident unavailable." });
        if (selected.event) {
          const stored = incidents.read(selected.event, selected.legacy);
          if (stored) { admission?.cached(); return send(200, stored); }
          // A server receipt may already be saved under its attempt identity.
          if (
            selected.event.operation === "request" &&
            selected.event.component === "provider" &&
            (selected.legacy?.uncertain ||
              selected.metrics.sources?.journal === false)
          )
            return send(503, { error: "Incident identity unavailable." });
        }
        const busy = () =>
          send(429, { error: "Analysis already in progress." });
        if (analyzing) return busy();
        analyzing = true;
        try {
          const analyze = async (owned = () => true) => {
            const authorized = () =>
              owned() &&
              current() &&
              (config.providerId !== "ollama" ||
                revision === ollama.revision) &&
              JSON.stringify(activeAssignments().managerChat) ===
                JSON.stringify(config);
            return analyzeMonitoring({
              current: authorized,
              assignment: config,
              assignmentProblem,
              policyProvider,
              readStats: async () => selected.metrics,
              context: await context(selected),
            });
          };
          const result = selected.event
            ? await incidents.run(selected.event, config, analyze)
            : await analyze();
          return result ? send(200, result) : busy();
        } finally {
          analyzing = false;
        }
      }
      const { metrics, logs, legacy } = await read();
      if (action === "metrics") return send(200, metrics);
      const rows = matchingEvents(logs, filters);
      return send(200, {
        asOf,
        partial: metrics.partial,
        total: rows.length,
        entries: rows.slice(offset, offset + limit).map((event) => ({
          ...event,
          grafana: observationWindow(eventWindow(event), monitoring).grafana,
          analysisStatus: ["error", "critical"].includes(event.level)
            ? incidents.status(event, legacy?.get(event.eventId))
            : null,
        })),
        hasMore: rows.length > offset + limit,
      });
    } catch (error) {
      if (error instanceof AdmissionDenied) return send(error.reply.status,error.reply.body);
      if (error instanceof BudgetExceeded)
        return send(422, {
          code: "budget_exceeded",
          error: "Analysis token budget exceeded.",
        });
      if (!current()) return send(403, { error: "Access denied." });
      return send(503, {
        error:
          action === "analyze"
            ? "Analysis unavailable. Check Manager Chat configuration and budget."
            : "Monitoring data unavailable.",
      });
    }
  };
}
