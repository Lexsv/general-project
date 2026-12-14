import { secretName } from "./execution-parameters.ts";
import { redactDiagnosticText } from "./normalized-failure.ts";

export type ExecutionEvidence = { request?: unknown; response?: unknown };
export const missingExecutionEvidence =
  "Raw request/response was not captured for this execution.";
// Capture JSON values only, never transport objects or headers. Bound traversal and
// serialized storage; the same projection is reapplied at the SQLite boundary.
export function capturedEvidence(value: unknown, credential = ""): unknown {
  let remaining = 24000,
    nodes = 0;
  const text = (value: string) =>
    redactDiagnosticText(value, credential).replace(
      /https?:\/\/[^\s"<>]+/gi,
      (raw) => {
        try {
          const url = new URL(raw);
          url.username = "";
          url.password = "";
          url.search = "";
          url.hash = "";
          return url.toString();
        } catch {
          return "[redacted URL]";
        }
      },
    );
  const visit = (item: unknown, depth: number): unknown => {
    if (++nodes > 2000 || depth > 10 || remaining <= 0)
      return "[capture limit]";
    if (typeof item === "string") {
      const safe = text(item),
        size = Math.min(remaining, 12000);
      remaining -= Math.min(safe.length, size);
      return safe.length > size
        ? safe.slice(0, size) + " [capture truncated]"
        : safe;
    }
    if (Array.isArray(item))
      return [
        ...item.slice(0, 200).map((v) => visit(v, depth + 1)),
        ...(item.length > 200 ? ["[capture truncated]"] : []),
      ];
    if (item && typeof item === "object") {
      const entries = Object.entries(item).filter(([, value]) => value !== undefined);
      return Object.fromEntries([
        ...entries.slice(0, 200)
          .map(([key, v]) => [
            text(key).slice(0, 128),
            secretName.test(key) ? "[redacted]" : visit(v, depth + 1),
          ]),
        ...(entries.length > 200 ? [["_captureTruncated", true]] : []),
      ]);
    }
    return typeof item === "number"
      ? Number.isFinite(item)
        ? item
        : null
      : typeof item === "boolean" || item === null
        ? item
        : null;
  };
  const result = visit(value, 0);
  return new TextEncoder().encode(JSON.stringify(result)).length > 65536
    ? { omitted: "Captured payload exceeded the storage limit." }
    : result;
}
export function executionCapture(credential = "") {
  const evidence: ExecutionEvidence = {};
  return {
    evidence,
    request(value: unknown) {
      evidence.request = capturedEvidence(value, credential);
    },
    response(value: unknown) {
      evidence.response = capturedEvidence(value, credential);
    },
  };
}
