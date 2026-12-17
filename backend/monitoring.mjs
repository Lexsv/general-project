import { usageDigest } from "./turn-usage.mjs";
import { beforeDispatch } from "../shared/experiment-contract.ts";
import { createHash } from "node:crypto";
import {
  isActiveProvider,
  providerSupportsPricing,
} from "../shared/active-providers.ts";
import { moneyUnits, unitsToUsd } from "../shared/routing-money.ts";
import { periods } from "../shared/monitoring.ts";
import { known } from "../shared/openai-model-catalog.ts";
import { catalog } from "../shared/opencode-catalog.ts";
import { httpFailure } from "../shared/normalized-failure.ts";
import { requestCost } from "../shared/request-cost.ts";

// Values from history are untrusted. Only numeric fields, fixed categories and
// pseudonymous references may cross the boundary. Never serialize source rows.
const valid = (n) =>
  Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;
const count = (n) => (valid(n) && Number.isSafeInteger(n) ? n : null);
const ref = (...parts) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 12);
const limit = 10000;
const categories = new Set(
  "refusal request authentication payment permission not_found timeout conflict gone request_too_large rate_limit service transport unsupported_protocol malformed_response http_error provider connection protocol execution_error invalid_arguments schema unknown_tool authorization cancelled unavailable incomplete persistence recovery dependency capacity invalid_definition ambiguous_tool catalog_expired route_changed unsupported_schema".split(
    " ",
  ),
);
const publicModels = new Set(catalog.map((m) => m.id));
export function modelName(name) {
  if (typeof name !== "string" || !name || name === "unknown") return null;
  return known(name) || publicModels.has(name) ? name : "model-" + ref(name);
}
const runReference = (session, run) =>
  typeof run === "string" && run ? ref("run", session, run) : null;
function event(data) {
  const http = data.httpStatus;
  return {
    ...data,
    eventId: ref(data.operation, data.reference),
    requestId: data.reference,
    correlationId: data.correlationId ?? null,
    service: data.service === undefined ? "backend" : data.service,
    durationMs: valid(data.durationMs) ? data.durationMs : null,
    httpStatus:
      Number.isInteger(http) && http >= 100 && http <= 599 ? http : null,
    category: categories.has(data.category)
      ? data.category
      : Number.isInteger(http) && http >= 400 && http <= 599
        ? httpFailure(http).category
        : null,
    attempt: count(data.attempt),
    provider: isActiveProvider(data.provider) ? data.provider : null,
    model: modelName(data.model),
    inputTokens: count(data.inputTokens),
    outputTokens: count(data.outputTokens),
    usd: valid(data.usd) ? data.usd : null,
    estimated: valid(data.usd) ? data.estimated : null,
  };
}

const top = (rows, key) =>
  rows
    .filter((r) => valid(r[key]))
    .sort((a, b) => b[key] - a[key] || a.reference.localeCompare(b.reference))
    .slice(0, 5)
    .map(({ reference, timestamp, [key]: value }) => ({
      reference,
      timestamp,
      value,
    }));

const runtimeKinds = {
  listening: ["backend", "debug", "Backend listener started"],
  database: ["database", "error", "SQLite operation failed"],
  backend: ["backend", "error", "Unhandled API operation failed"],
  export: ["infrastructure", "warning", "Monitoring snapshot export failed"],
};
export function monitoringSnapshot(
  db,
  period,
  asOf = Date.now(),
  runtime = [],
) {
  if (!Object.hasOwn(periods, period)) throw Error("Invalid period");
  const since = asOf - periods[period] * 3600000;
  const logs = [];
  const legacy = new Map();
  const emit = (data) => {
    const entry = event(data);
    logs.push(entry);
    return entry;
  };
  let partial = false,
    sources = 0,
    agentSource = false;
  function read(sql, add, onTruncated) {
    try {
      let seen = 0;
      for (const row of db.prepare(sql).iterate()) {
        if (++seen > limit) {
          partial = true;
          onTruncated?.();
          break;
        }
        add(row);
      }
      sources++;
      return true;
    } catch {
      partial = true;
      return false;
    }
  }
  function inPeriod(at) {
    return Number.isSafeInteger(at) && at >= since && at <= asOf;
  }
  function record({
    reference,
    timestamp,
    component,
    status,
    provider,
    ms,
    input,
    output,
    cost,
    ...detail
  }) {
    const failed = ["failed", "timed-out", "Failed"].includes(status);
    const completed = ["completed", "Success", "succeeded"].includes(status);
    const priced =
      isActiveProvider(provider) &&
      providerSupportsPricing(provider) &&
      valid(cost?.usd);
    return emit({
      ...detail,
      operation: "request",
      provider,
      durationMs: ms,
      inputTokens: input,
      outputTokens: output,
      usd: priced ? cost.usd : null,
      estimated: priced && cost.estimated !== false,
      reference,
      timestamp,
      component,
      level: failed ? "error" : completed ? "info" : "warning",
      message:
        status === "cancelled"
          ? "Provider request cancelled"
          : failed
            ? "Provider request failed"
            : completed
              ? "Provider request completed"
              : "Provider request unfinished",
    });
  }

  for (const { kind, timestamp, id } of runtime) {
    if (!inPeriod(timestamp) || !Object.hasOwn(runtimeKinds, kind)) continue;
    const [component, level, message] = runtimeKinds[kind];
    emit({
      reference: ref("runtime", id),
      timestamp,
      component,
      level,
      message,
      operation: kind,
      httpStatus: level === "error" ? 500 : null,
      category: kind === "database" ? "persistence" : null,
    });
  }
  // The final receipt supersedes earlier running checkpoints of the same meter.
  const histories = ["history_events", "week3_history_events"];
  const metered = new Map();
  const receiptOperations = new Set(),
    receiptAttempts = new Set();
  let receiptSources = 0;
  const legacyFailures = new Map();
  const overflow = [];
  for (const table of histories) {
    const seen = new Set();
    const add = (row) => {
      const m = JSON.parse(row.payload);
      if (m?.sessionId !== row.sessionId || typeof m.id !== "string") return;
      const key = ref(table, row.sessionId, m.id);
      if (seen.has(key)) return;
      seen.add(key);
      // Meter start may predate the selected window even when the retry is in it.
      const group = ref(row.sessionId, m.runId, m.provider);

      const cost = valid(m.providerRequestCost)
        ? {
            usd: m.providerRequestCost,
            estimated: m.providerCostEstimated === true,
          }
        : count(m.actualInputTokens) != null &&
            count(m.actualOutputTokens) != null &&
            (m.actualPricing ?? m.pricing)?.currency === "USD"
          ? { usd: m.estimatedRequestCost, estimated: true }
          : null;
      const receipt = record({
        reference: key,
        timestamp: m.startedAt,
        component: "provider",
        status: m.status,
        provider: m.provider,
        ms:
          valid(m.endedAt) && valid(m.startedAt)
            ? m.endedAt - m.startedAt
            : null,
        input: m.actualInputTokens,
        output: m.actualOutputTokens,
        cost,
        correlationId: runReference(row.sessionId, m.runId),
        model: m.actualModel ?? m.model,
        httpStatus: m.httpStatus,
        category: m.category,
        service: m.service === "backend" ? "backend" : null,
      });
      // A server capability probe can be journaled as extraction. Match
      // only its exact operation or attempt ID, never a timing coincidence.
      // A retry retains the original meter ID only on the last attempt.
      // Older server receipts have no attempt ID. Index their shared initial
      // start time, then require a unique finish within a journaled attempt.
      if (
        m.requestKind !== "extraction" &&
        !m.priorAttemptId &&
        m.status === "failed" &&
        valid(m.endedAt) &&
        row.id === "usage-" + usageDigest(row.sessionId, m.runId, m.id)
      ) {
        const start = ref(group, m.startedAt);
        const failures = legacyFailures.get(start) ?? [];
        if (failures.length < 32) failures.push(receipt);
        else partial = true;
        legacyFailures.set(start, failures);
      }
      const identity = m.priorAttemptId
        ? ["attempt", m.priorAttemptId]
        : ["operation", m.id];
      if (typeof identity[1] === "string")
        (m.priorAttemptId ? receiptAttempts : receiptOperations).add(
          identity[1],
        );
      const keyId = ref(group, ...identity);
      metered.set(keyId, metered.has(keyId) ? null : receipt);
    };
    let clipped = false;
    if (
      read(
        `SELECT id, sessionId, payload FROM ${table} WHERE type='metering' ORDER BY rowid DESC LIMIT ${limit + 1}`,
        add,
        () => {
          clipped = true;
        },
      )
    ) {
      receiptSources++;
      if (clipped)
        overflow.push({
          table,
          add,
          byId: db.prepare(
            `SELECT id,sessionId,payload FROM ${table} WHERE id=? AND sessionId=? AND type='metering'`,
          ),
        });
    }
  }

  const starts = new Map();
  function journalReceipt(group, a, latest) {
    const key = ref(group, "operation", a.operation_id);
    if (latest && overflow.length) {
      // The converse cutoff is also possible. Server receipts have a stable
      // primary key even when their history row is older than the scan.
      const id = "usage-" + usageDigest(a.session_id, a.run_id, a.operation_id);
      for (const { byId, add } of overflow) {
        const row = byId.get(id, a.session_id);
        if (row) add(row);
      }
    }
    const final = metered.get(key);
    if (latest) {
      starts.set(a.operation_id, final?.timestamp);
      return final;
    }
    const prior = metered.get(ref(group, "attempt", a.id));
    if (prior !== undefined || !final || a.state !== "Failed") return prior;
    const candidates = legacyFailures
      .get(ref(group, starts.get(a.operation_id)))
      ?.filter(
        (r) =>
          r !== final &&
          !r.attempt &&
          r.durationMs != null &&
          r.timestamp + r.durationMs >= a.started &&
          r.timestamp + r.durationMs <= a.ended,
      );
    return candidates?.length === 1 ? candidates[0] : undefined;
  }
  function tool(reference, timestamp, state, detail) {
    const failed = state === "Failed" || state === "failed";
    const completed = state === "Success" || state === "completed";
    emit({
      ...detail,
      operation: "tool",
      timestamp,
      reference,
      component: detail.mcp ? "mcp" : "tool",
      level: completed ? "info" : failed ? "error" : "warning",
      message: completed
        ? "Tool call completed"
        : failed
          ? "Tool call failed"
          : "Tool call unsettled",
    });
  }
  const journalTools = new Set();
  // Journal attempts supply retry ordinals, tools and unmetered provider work.
  // Never select arguments, results, captured payloads or diagnostic text.
  const projection = `SELECT a.id,a.operation_id,a.started,a.ended,a.ordinal,a.state,o.kind,o.target,o.run_id,r.session_id,
      CASE WHEN json_valid(a.error) THEN a.error ->> '$.code' END AS category
    FROM week4_attempts a JOIN week4_operations o ON o.id=a.operation_id
    JOIN week4_runs r ON r.id=o.run_id`;
  const attempts = new Map();
  let truncated = false;
  const journal = read(
    projection + ` ORDER BY a.rowid DESC LIMIT ${limit + 1}`,
    (a) => attempts.set(a.id, a),
    () => {
      truncated = true;
    },
  );
  if (truncated && metered.size) {
    // Other activity (notably tools) can evict an attempt before its meter.
    // Recover just those operations via the attempt and (operation, ordinal)
    // indexes. Include the siblings to distinguish final and prior receipts.
    const operation = db.prepare(
      "SELECT operation_id FROM week4_attempts WHERE id=?",
    );
    for (const id of receiptAttempts) {
      const row = operation.get(id);
      if (row) receiptOperations.add(row.operation_id);
    }
    const lookup = db.prepare(
      projection + " WHERE a.operation_id=? ORDER BY a.ordinal DESC LIMIT 32",
    );
    for (const id of receiptOperations) {
      for (const a of lookup.iterate(id)) attempts.set(a.id, a);
    }
  }
  [...attempts.values()]
    .sort((a, b) => b.ordinal - a.ordinal)
    .forEach((a) => {
      // Always reconcile the latest operation receipt, including above a pinned asOf.
      const reference = ref("attempt", a.id);
      const correlationId = runReference(a.session_id, a.run_id);
      const detail = {
        correlationId,
        attempt: a.ordinal,
        category: a.category,
      };
      const component =
        a.kind === "tool"
          ? a.target.startsWith("mcp:")
            ? "mcp"
            : "tool"
          : a.session_id
            ? "provider"
            : "scheduler";
      const group = ref(a.session_id, a.run_id, a.target);
      const latest = !starts.has(a.operation_id);
      const match =
        a.kind === "llm" ? journalReceipt(group, a, latest) : undefined;
      if (a.ordinal > 1 && inPeriod(a.started))
        emit({
          timestamp: a.started,
          reference,
          component,
          operation: "retry",
          level: "warning",
          message: "Retry dispatched",
          correlationId,
          attempt: a.ordinal,
          provider: a.kind === "llm" ? a.target : null,
        });
      if (a.kind === "tool") {
        journalTools.add(ref(a.session_id, a.run_id));
        if (inPeriod(a.started))
          tool(reference, a.started, a.state, {
            ...detail,
            mcp: component === "mcp",
            durationMs: valid(a.ended) ? a.ended - a.started : null,
          });
      } else {
        if (match) {
          // The journal records transport completion. A successful transport can
          // still fail parsing in the adapter. Count exactly one request.
          const expected =
            a.state === "Success"
              ? "info"
              : a.state === "Failed"
                ? "error"
                : "warning";
          if (inPeriod(a.started) && match.level !== expected) partial = true;
          if (a.state === "Cancelled") {
            match.level = "warning";
            match.message = "Provider request cancelled";
            match.category = "cancelled";
          } else if (a.state === "Failed") {
            match.level = "error";
            match.message = "Provider request failed";
          }
          match.service = "backend";
          match.attempt = count(a.ordinal);
          // Journal identity is stable with or without a receipt. Retain the
          // exact old key and timestamp only for an unambiguous receipt match.
          const id = ref("request", reference);
          legacy.set(id, {
            eventId: match.eventId,
            timestamp: latest && a.ordinal === 1 ? match.timestamp : a.started,
          });
          match.eventId = id;
          match.requestId = match.reference = reference;
          match.timestamp = a.started;
          match.durationMs =
            valid(a.ended) && a.ended >= a.started ? a.ended - a.started : null;
          if (!match.category && categories.has(a.category))
            match.category = a.category;
          return;
        }
        if (!inPeriod(a.started)) return;
        if (match === null || !latest) partial = true;
        if (
          a.session_id &&
          (match === null ||
            overflow.length ||
            receiptSources < histories.length)
        ) {
          // Old rows with arbitrary history IDs can only be reconciled for a
          // unique final retry with the exact operation key and dispatch time.
          // Otherwise retain canonical replay but never spend on a guess.
          const alias =
            latest && a.ordinal > 1 && overflow.length === 1 && match !== null
              ? {
                  eventId: ref(
                    "request",
                    ref(overflow[0].table, a.session_id, a.operation_id),
                  ),
                  timestamp: a.started,
                }
              : {};
          legacy.set(ref("request", reference), { ...alias, uncertain: true });
        }
        record({
          reference,
          timestamp: a.started,
          component: a.session_id ? "provider" : "scheduler",
          status: a.state,
          provider: a.target,
          ms: valid(a.ended) ? a.ended - a.started : null,
          ...detail,
        });
      }
    });

  // Older conversations have call/result pairs without a durable journal.
  for (const table of histories) {
    const seen = new Set();
    read(
      `SELECT sessionId,payload ->> '$.runId' AS runId,payload ->> '$.id' AS id,
      payload ->> '$.startedAt' AS started,payload ->> '$.endedAt' AS ended,payload ->> '$.toolId' LIKE 'mcp:%' AS mcp,payload ->> '$.status' AS state
      FROM ${table} WHERE type IN ('tool-call','tool-result') ORDER BY rowid DESC LIMIT ${limit + 1}`,
      (row) => {
        if (
          typeof row.id !== "string" ||
          journalTools.has(ref(row.sessionId, row.runId))
        )
          return;
        const key = ref(table, "tool", row.sessionId, row.runId, row.id);
        if (seen.has(key)) return;
        seen.add(key);
        if (inPeriod(row.started) && row.state !== "skipped")
          tool(key, row.started, row.state, {
            correlationId: runReference(row.sessionId, row.runId),
            mcp: !!row.mcp,
            durationMs: valid(row.ended) ? row.ended - row.started : null,
            service: null,
          });
      },
    );
  }

  agentSource = read(
    `SELECT id,session_id,created,updated,state FROM week4_runs ORDER BY rowid DESC LIMIT ${limit + 1}`,
    (r) => {
      if (!inPeriod(r.created)) return;
      const failed = ["Failed", "RequiresReview", "PartialSuccess"].includes(
        r.state,
      );
      const settled = failed || ["Completed", "Cancelled"].includes(r.state);
      emit({
        timestamp: r.created,
        reference: ref("agent", r.id),
        correlationId: runReference(r.session_id, r.id),
        component: r.session_id ? "manager" : "scheduler",
        operation: "agent",
        durationMs: settled ? r.updated - r.created : null,
        level:
          r.state === "RequiresReview"
            ? "critical"
            : failed
              ? "error"
              : r.state === "Completed"
                ? "info"
                : "warning",
        message: failed
          ? "Agent execution reported a failure"
          : r.state === "Completed"
            ? "Agent execution completed"
            : "Agent execution unsettled",
      });
    },
  );
  read(
    `SELECT session_id,request_id,created_at,action FROM worker_events ORDER BY rowid DESC LIMIT ${limit + 1}`,
    (r) => {
      if (!inPeriod(r.created_at)) return;
      const validator = [
        "validation_accepted",
        "validation_rejected",
        "evaluate",
      ].includes(r.action);
      const failed = ["execution_failed", "failure"].includes(r.action);
      emit({
        timestamp: r.created_at,
        reference: ref("worker", r.session_id, r.request_id),
        correlationId: ref("worker", r.session_id),
        component: validator ? "validator" : "worker",
        operation: validator ? "validation" : "transition",
        level: failed
          ? "error"
          : r.action === "validation_rejected"
            ? "warning"
            : "info",
        message: failed
          ? "Worker execution failed"
          : r.action === "validation_rejected"
            ? "Validation rejected"
            : validator
              ? "Validation recorded"
              : "Worker transition recorded",
      });
    },
  );
  // SQLite projects only the accounting subset of saved Playground attempts.
  const playground = read(
    `WITH recent AS (SELECT id,document FROM experiment_runs ORDER BY rowid DESC LIMIT 500),
    groups AS (
      SELECT r.id, x.key AS idx, x.value ->> '$.expert.provider' AS provider,
        x.value ->> '$.expert.model' AS configured, r.document ->> '$.snapshot.routing.config.mode' AS mode,
        x.value -> '$.attempts' AS attempts FROM recent r, json_each(r.document,'$.results') x
      UNION ALL SELECT id,-1,document ->> '$.snapshot.evaluator.provider',document ->> '$.snapshot.evaluator.model',NULL,document -> '$.evaluations' FROM recent)
    SELECT g.id,g.idx,g.mode,a.key AS position,
      coalesce(a.value ->> '$.actualModel',a.value ->> '$.route.model',g.configured) AS displayModel,
      a.value ->> '$.failure.category' AS category,a.value ->> '$.failure.httpStatus' AS http,a.value ->> '$.startedAt' AS at_ms,
      coalesce(a.value ->> '$.route.provider',g.provider) AS provider,
      a.value ->> '$.status' AS status,a.value ->> '$.ms' AS ms,
      a.value ->> '$.usage.input' AS input,a.value ->> '$.usage.output' AS output,
      a.value ->> '$.usage.cachedInput' AS cachedInput,
      a.value ->> '$.usage.cacheWriteInput' AS cacheWriteInput,
      a.value ->> '$.usage.longCacheWriteInput' AS longCacheWriteInput,
      a.value ->> '$.usage.billingIncomplete' AS billingIncomplete,
      a.value ->> '$.route.reason' AS reason,a.value ->> '$.dispatched' AS dispatched,
      a.value ->> '$.error' = 'Request cancelled.' AS cancelled,
      a.value ->> '$.actualModel' AS model, a.value ->> '$.route.provider' AS routed,
      a.value -> '$.cost' AS cost FROM groups g,json_each(g.attempts) a
      LIMIT ${limit + 1}`,
    (a) => {
      if (!Number.isSafeInteger(a.at_ms)) {
        partial = true;
        return;
      }
      if (!inPeriod(a.at_ms)) return;
      const reference = ref("routing", a.id, a.idx, a.position);
      const cancelled =
        a.cancelled || a.reason === "cancelled" || a.status === "cancelled";
      const planned = beforeDispatch(
        a.reason,
        a.dispatched === 0 ? false : undefined,
      );
      const checkpoint =
        a.status === "running" ||
        (a.status === "incomplete" &&
          a.ms === 0 &&
          a.http == null &&
          a.input == null &&
          a.output == null &&
          !a.model &&
          !a.reason);
      if (checkpoint && !planned) partial = true;
      if (planned || checkpoint) {
        emit({
          reference,
          timestamp: a.at_ms,
          operation: "checkpoint",
          component: "routing",
          level: "warning",
          service: null,
          correlationId: ref("experiment", a.id, a.idx),
          attempt: a.position + 1,
          provider: a.provider,
          model: a.displayModel,
          category: planned
            ? cancelled || a.reason === "cancelled-before-dispatch"
              ? "cancelled"
              : a.reason === "eligibility-changed-before-dispatch"
                ? "route_changed"
                : "unavailable"
            : "incomplete",
          message: planned
            ? a.dispatched === 0 && !cancelled
              ? "Provider dispatch unavailable"
              : "Provider dispatch cancelled"
            : "Provider dispatch unconfirmed",
        });
        return;
      }
      const receipt = JSON.parse(a.cost ?? "null");
      const cost = a.routed
        ? receipt
        : requestCost(
            {
              cost: receipt,
              status: a.status,
              actualModel: a.model,
              usage: {
                input: a.input,
                output: a.output,
                billingIncomplete: a.billingIncomplete,
                cachedInput: a.cachedInput ?? undefined,
                cacheWriteInput: a.cacheWriteInput ?? undefined,
                longCacheWriteInput: a.longCacheWriteInput ?? undefined,
              },
            },
            a.provider,
          );
      const detail = {
        correlationId: ref("experiment", a.id, a.idx),
        service: null,
        model: a.displayModel,
        attempt: a.position + 1,
      };
      if (a.routed && a.mode === "hybrid" && a.position > 0)
        emit({
          ...detail,
          reference,
          operation: "fallback",
          level: "warning",
          timestamp: a.at_ms,
          component: "routing",
          message: "Fallback provider dispatched",
          provider: a.provider,
        });
      record({
        reference,
        timestamp: a.at_ms,
        component: "routing",
        status: cancelled ? "cancelled" : a.status,
        provider: a.provider,
        ms: a.ms,
        input: a.input,
        output: a.output,
        cost,
        ...detail,
        category: cancelled
          ? "cancelled"
          : a.status === "timed-out"
            ? "timeout"
            : a.provider === "ollama" && a.http >= 400
              ? httpFailure(a.http).category
              : a.category,
        httpStatus: a.http,
      });
    },
  );
  if (!sources) throw Error("Telemetry unavailable");
  if (
    playground &&
    db
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='experiment_runs'")
      .get() &&
    db.prepare("SELECT 1 FROM experiment_runs LIMIT 1 OFFSET 500").get()
  )
    partial = true;
  const visible = logs.filter((e) => inPeriod(e.timestamp));
  visible.sort(
    (a, b) => b.timestamp - a.timestamp || a.eventId.localeCompare(b.eventId),
  );
  return {
    metrics: summarize(visible, {
      sources: { receiptSources, journal, playground },
      period,
      asOf,
      partial,
      retries: journal ? 0 : null,
      toolCalls: journal ? 0 : null,
      agentRuns: agentSource ? 0 : null,
    }),
    logs: visible,
    legacy,
  };
}

export function summarize(logs, base) {
  const { period, asOf, partial } = base;
  const requests = logs
    .filter((e) => e.operation === "request")
    .map((e) => ({
      ...e,
      input: e.inputTokens,
      output: e.outputTokens,
      ms: e.durationMs,
      failed: e.level === "error",
      distribution: !e.provider
        ? "unknown"
        : e.provider === "ollama"
          ? "local"
          : "cloud",
    }));
  const tools = logs.filter((e) => e.operation === "tool");
  const agents = logs.filter((e) => e.operation === "agent");
  const groups = new Map();
  const reliability = new Map();
  for (const r of requests) {
    const totals = reliability.get(r.provider) ?? {
      provider: r.provider,
      requests: 0,
      errors: 0,
    };
    totals.requests++;
    if (r.failed) totals.errors++;
    reliability.set(r.provider, totals);
    const id = JSON.stringify([r.provider, r.model]);
    const group = groups.get(id) ?? {
      provider: r.provider,
      model: r.model,
      requests: 0,
      errors: 0,
    };
    group.requests++;
    if (r.failed) group.errors++;
    groups.set(id, group);
  }
  const values = (key) => requests.map((row) => row[key]).filter(valid);
  const input = values("input"),
    output = values("output"),
    times = values("ms").sort((a, b) => a - b);
  const total = (list) =>
    list.length ? list.reduce((s, n) => s + n, 0) : null;
  const cost = (estimated) => {
    const priced = requests.filter(
      (r) => valid(r.usd) && r.estimated === estimated,
    );
    return priced.length
      ? unitsToUsd(priced.reduce((sum, r) => sum + moneyUnits(r.usd), 0n))
      : null;
  };
  const distribution = (key) =>
    requests.filter((r) => r.distribution === key).length;
  const sources = base.sources;
  const observed =
    !sources ||
    sources.journal ||
    sources.playground ||
    sources.receiptSources > 0 ||
    requests.length > 0;
  const unpriced = requests.filter(
    (r) => r.distribution !== "local" && !valid(r.usd),
  ).length;
  const billing =
    !observed || (!requests.length && partial)
      ? "unavailable"
      : unpriced
        ? values("usd").length
          ? "partial"
          : "unavailable"
        : partial
          ? "partial"
          : "complete";
  const metrics = {
    sources,
    billing,
    asOf,
    period,
    partial,
    requests: observed ? requests.length : null,
    errors: observed ? requests.filter((r) => r.failed).length : null,
    eventCount: logs.length,
    eventErrors: logs.filter((e) => ["error", "critical"].includes(e.level))
      .length,
    retries:
      base.retries == null
        ? null
        : logs.filter((e) => e.operation === "retry").length,
    fallbacks:
      sources && !sources.playground
        ? null
        : logs.filter((e) => e.operation === "fallback").length,
    toolCalls: tools.length || base.toolCalls != null ? tools.length : null,
    toolErrors:
      tools.length || base.toolCalls != null
        ? tools.filter((e) => e.level === "error").length
        : null,
    agentRuns: base.agentRuns == null ? null : agents.length,
    agentErrors:
      base.agentRuns == null
        ? null
        : agents.filter((e) => ["error", "critical"].includes(e.level)).length,
    providerReliability: [...reliability.values()],
    providers: [...groups.values()]
      .sort((a, b) => b.requests - a.requests)
      .slice(0, 20),
    providersTruncated: groups.size > 20,
    local: observed ? distribution("local") : null,
    cloud: observed ? distribution("cloud") : null,
    unknown: observed ? distribution("unknown") : null,
    inputTokens: total(input),
    outputTokens: total(output),
    reportedUsd: cost(false),
    estimatedUsd: cost(true),
    averageMs: times.length ? total(times) / times.length : null,
    p95Ms: times[Math.ceil(times.length * 0.95) - 1] ?? null,
    coverage: {
      input: input.length,
      output: output.length,
      priced: values("usd").length,
      timed: times.length,
    },
    expensive: top(requests, "usd"),
    slow: top(requests, "ms"),
  };
  return metrics;
}
