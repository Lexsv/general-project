import { outputLimitDiagnostic } from "../shared/completion-diagnostic";
import { Box, Stack, Typography } from "@mui/material";
import { ExecutionTable } from "./knowledge-execution-table";
import {
  performanceColumns,
  performanceValue,
  formatPerformance,
} from "./performance-metrics";
import { requestCost, formatCost, unavailableCostLabel } from "../shared/request-cost";
import { totals, type Attempt, type Result } from "../shared/models";
import { formatTokens, seconds } from "./result-format";
import { statusLabel } from "./labels";
import { technicalStatus } from "../shared/result-status";
export const resultHeadingStyle = {
  fontWeight: 700,
  color: "primary.dark",
} as const;
export type MetadataRow = readonly [string, string];
const duration = (ms?: number) =>
  ms !== undefined && Number.isFinite(ms) && ms >= 0 ? seconds(ms) : "N/A";
export function resultMetadataRows(
  result: Result,
  attempt: Attempt | undefined,
  includeTotals = true,
) {
  const captured = attempt?.executionParameters;
  const options =
    captured?.options &&
    typeof captured.options === "object" &&
    !Array.isArray(captured.options)
      ? (captured.options as Record<string, unknown>)
      : captured;
  const capturedLimit =
    options?.num_predict ??
    captured?.max_output_tokens ??
    captured?.max_completion_tokens;
  const settings: MetadataRow[] = [
    ["Provider", result.expert.provider ?? "Not available"],
    ["Actual model", attempt?.actualModel ?? "Not available"],
    ["Requested model", result.expert.model],
    [
      "Reasoning effort",
      result.expert.reasoning
        ? statusLabel(result.expert.reasoning)
        : "Not available",
    ],
    [
      "Output token limit",
      typeof capturedLimit === "number" &&
      Number.isFinite(capturedLimit) &&
      capturedLimit >= 0
        ? formatTokens(capturedLimit)
        : result.expert.parameters
          ? (() => {
              const row = result.expert.parameters.find(
                (p) => p.enabled && p.key === "max_output_tokens",
              );
              return row ? formatTokens(Number(row.value)) : "Not available";
            })()
          : formatTokens(result.expert.maxTokens),
    ],
  ];
  const completion = outputLimitDiagnostic(attempt);
  if (completion) settings.push(
    ["Diagnostic code", completion.code],
    ["HTTP status", completion.httpStatus === undefined ? "N/A" : String(completion.httpStatus)],
    ["Native completion reason", completion.nativeReason ?? "N/A"],
  );
  settings.push([
    "Thinking mode",
    typeof captured?.think === "boolean"
      ? captured.think
        ? "Enabled"
        : "Disabled"
      : "N/A",
  ]);
  for (const [key, label] of [
    ["temperature", "Temperature"],
    ["top_p", "Top P"],
    ["top_k", "Top K"],
    ["num_ctx", "Context length"],
    ["seed", "Seed"],
  ] as const) {
    const value = options?.[key];
    if (value !== undefined)
      settings.push([
        label,
        typeof value === "number" && Number.isFinite(value)
          ? String(value)
          : "N/A",
      ]);
  }
  const metrics: MetadataRow[] = [
    ["Input tokens", formatTokens(attempt?.usage?.input)],
    ["Output tokens", formatTokens(attempt?.usage?.output)],
    ...(attempt?.usage?.reasoning !== undefined
      ? [
          [
            "Reasoning tokens",
            formatTokens(attempt.usage.reasoning),
          ] as MetadataRow,
        ]
      : []),
    [
      "Request duration",
      attempt?.status === "running" ? "Running" : duration(attempt?.ms),
    ],
  ];
  if (technicalStatus(attempt) === "timed-out")
    settings.push([
      "Configured timeout limit",
      typeof attempt?.failure?.timeoutMs === "number" &&
      Number.isFinite(attempt.failure.timeoutMs) &&
      attempt.failure.timeoutMs > 0
        ? seconds(attempt.failure.timeoutMs)
        : "N/A",
    ]);
  for (const [key, label] of performanceColumns)
    metrics.push([
      label,
      formatPerformance(key, performanceValue(attempt, key)),
    ]);
  const cost = requestCost(attempt, result.expert.provider);
  metrics.push([
    "Request cost (USD)",
    cost
      ? `${cost.estimated ? "~" : ""}${formatCost(cost.usd)}${cost.estimated ? " (estimate)" : ""}`
      : unavailableCostLabel(result.expert.provider),
  ]);
  const aggregate = totals(result.attempts);
  if (includeTotals)
    metrics.push(
      [
        "Total input tokens across participant attempts",
        formatTokens(aggregate.input),
      ],
      [
        "Total output tokens across participant attempts",
        formatTokens(aggregate.output),
      ],
      [
        "Total participant request time across attempts",
        result.attempts.some((item) => item.status === "running")
          ? "Running"
          : result.attempts.length &&
              result.attempts.every(
                (item) => Number.isFinite(item.ms) && item.ms >= 0,
              )
            ? duration(result.attempts.reduce((sum, item) => sum + item.ms, 0))
            : "Not available",
      ],
    );
  const tokens = metrics.filter(
    ([label]) => /tokens/i.test(label) && !label.includes("Speed"),
  );
  const performance = metrics.filter((row) => !tokens.includes(row));
  return {
    settings,
    metrics,
    tokens,
    performance,
    partial: includeTotals && aggregate.partial,
  };
}
export function ResultMetadata({
  result,
  attempt,
  includeTotals = true,
  labelPrefix = "Participant",
  showConfiguration = true,
}: {
  result: Result;
  attempt?: Attempt;
  includeTotals?: boolean;
  labelPrefix?: string;
  showConfiguration?: boolean;
}) {
  const rows = resultMetadataRows(result, attempt, includeTotals);
  const groups: [string, MetadataRow[]][] = [
    ...(showConfiguration
      ? [["Configuration", rows.settings] as [string, MetadataRow[]]]
      : []),
    ["Token Usage", rows.tokens],
    ["Performance", rows.performance],
  ];
  return (
    <Stack spacing={0.75} sx={{ minWidth: 0 }}>
      <Box
        aria-label={`${labelPrefix} metrics`}
        sx={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "flex-start",
          gap: 1.5,
          minWidth: 0,
        }}
      >
        {groups.map(([title, values]) => (
          <ExecutionTable
            key={title}
            title={title}
            basis={240}
            compact
            labelWidth="62%"
            rows={values.map(([label, value]) => ({
              label,
              value: value === "Not available" ? "N/A" : value,
            }))}
          />
        ))}
      </Box>
      {attempt?.usage?.reasoning !== undefined && (
        <Typography variant="caption" color="text.secondary">
          Reasoning tokens are included in output tokens, not added again.
        </Typography>
      )}
      {rows.partial && (
        <Typography variant="caption" color="text.secondary">
          Totals are partial: some attempts did not report complete token usage.
        </Typography>
      )}
    </Stack>
  );
}
