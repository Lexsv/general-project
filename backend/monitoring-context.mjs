import { periods } from "../shared/monitoring.ts";
import { summarize } from "./monitoring.mjs";

export function matchingEvents(logs, { level, component, search, reference }) {
  const term = search?.trim().toLowerCase();
  return logs.filter(
    (e) =>
      (!level || e.level === level) &&
      (!component || e.component === component) &&
      (!reference || e.reference.includes(reference)) &&
      (!term ||
        [
          e.message,
          e.operation,
          e.provider,
          e.model,
          e.category,
          e.component,
          e.eventId,
          e.correlationId,
          e.reference,
          e.service,
          e.httpStatus,
        ].some((v) => v != null && String(v).toLowerCase().includes(term))),
  );
}

export function eventWindow(event) {
  return {
    service: event.service,
    start: event.timestamp,
    end: event.timestamp + (event.durationMs ?? 0),
  };
}

export function selectContext(
  { metrics, logs, legacy },
  { scope, eventId, ...filters },
) {
  const { period, asOf } = metrics;
  if (scope === "error" || scope === "detail") {
    const event = logs.find((e) => e.eventId === eventId);
    if (
      !event ||
      (scope === "error" && !["error", "critical"].includes(event.level))
    )
      return null;
    const related = logs
      .filter(
        (e) =>
          e !== event &&
          (e.reference === event.reference ||
            (event.correlationId && e.correlationId === event.correlationId)),
      )
      .sort(
        (a, b) =>
          Math.abs(a.timestamp - event.timestamp) -
          Math.abs(b.timestamp - event.timestamp),
      );
    const rows = related.slice(0, 24);
    const truncated = related.length > rows.length;
    return {
      scope,
      event,
      legacy: legacy?.get(event.eventId),
      related: rows,
      truncated,
      metrics: summarize([event, ...rows], {
        ...metrics,
        partial: metrics.partial || truncated,
      }),
      window: eventWindow(event),
    };
  }
  if (scope === "filtered") {
    const rows = matchingEvents(logs, filters);
    const relevant = rows.filter((e) => e.service === "backend");
    return {
      scope,
      metrics: summarize(rows, metrics),
      window: relevant.length
        ? {
            service: "backend",
            start: relevant.at(-1).timestamp,
            end: relevant.reduce(
              (v, e) => Math.max(v, e.timestamp + (e.durationMs ?? 0)),
              0,
            ),
          }
        : null,
    };
  }
  return {
    scope: "system",
    metrics,
    window: {
      service: "backend",
      start: asOf - periods[period] * 3600000,
      end: asOf,
      period: true,
    },
  };
}
