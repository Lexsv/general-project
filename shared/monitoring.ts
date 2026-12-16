export const periods = { "1h": 1, "24h": 24, "7d": 168, "30d": 720 } as const;
export type Period = keyof typeof periods;
export const levels = [
  "critical",
  "error",
  "warning",
  "info",
  "debug",
] as const;
export const components = [
  "provider",
  "routing",
  "tool",
  "scheduler",
  "backend",
  "manager",
  "worker",
  "validator",
  "mcp",
  "database",
  "infrastructure",
] as const;
export type SavedAnalysis = Analysis & {
  eventId: string;
  status: "completed";
  analyzedAt: number;
  provider: string;
  model: string | null;
  coverage: "complete" | "partial";
};
export type LogEntry = {
  grafana?: string | null;
  analysisStatus?: "analyzing" | "completed" | "failed" | null;
  timestamp: number;
  level: (typeof levels)[number];
  component: (typeof components)[number];
  message: string;
  reference: string;
  operation?: string;
  eventId?: string;
  requestId?: string;
  correlationId?: string | null;
  service?: string | null;
  durationMs?: number | null;
  attempt?: number | null;
  httpStatus?: number | null;
  category?: string | null;
  provider?: string | null;
  model?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  usd?: number | null;
  estimated?: boolean | null;
};
export type LogPage = {
  entries: LogEntry[];
  total?: number;
  hasMore: boolean;
  partial: boolean;
  asOf: number;
};
export type RankedRequest = {
  reference: string;
  timestamp: number;
  value: number;
};
export type Metrics = {
  asOf: number;
  period: Period;
  partial: boolean;
  requests: number | null;
  errors: number | null;
  retries: number | null;
  toolCalls: number | null;
  toolErrors: number | null;
  agentRuns?: number | null;
  agentErrors?: number | null;
  fallbacks?: number | null;
  sources?: { receiptSources: number; journal: boolean; playground: boolean };
  billing?: "complete" | "partial" | "unavailable";
  eventCount?: number;
  eventErrors?: number;
  providers?: {
    provider: string | null;
    model: string | null;
    requests: number;
    errors: number;
  }[];
  providersTruncated?: boolean;
  local: number | null;
  cloud: number | null;
  unknown: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reportedUsd: number | null;
  estimatedUsd: number | null;
  averageMs: number | null;
  p95Ms: number | null;
  coverage: { input: number; output: number; priced: number; timed: number };
  expensive: RankedRequest[];
  slow: RankedRequest[];
};
export type Analysis = {
  scope: "error" | "filtered" | "system";
  matched: number;
  partial: boolean;
  facts: string[];
  probableCause: string;
  evidence: string[];
  alternatives: string;
  confidence: string;
  actions: string[];
  verification: string[];
  missing: string[];
  summary: string;
  findings: { issue: string; recommendation: string }[];
};
export type EventDetails = {
  analysis?: SavedAnalysis | null;
  event: LogEntry;
  related: LogEntry[];
  partial: boolean;
  truncated: boolean;
  infrastructure: {
    state: "disabled" | "available" | "partial" | "unavailable";
    service: string | null;
    from: number;
    to: number;
    sampleSeconds: number;
    grafana: string | null;
    values: Record<string, number | null>;
    expectedSamples?: number | null;
    history?: {
      from: number;
      observations?: Record<string,number>;
      complete?: boolean;
      oomKills: number | null;
      series: Partial<
        Record<
          "readBps" | "writeBps" | "receivedBps" | "sentBps",
          [number, number][]
        >
      >;
    } | null;
  };
};

// A missing source and a missing receipt are independent coverage gaps.
export function missingReceipts(m: Metrics) {
  return (
    m.requests == null ||
    m.cloud == null ||
    !!m.unknown ||
    m.coverage.timed < m.requests ||
    m.coverage.priced < m.cloud ||
    m.coverage.input < m.requests ||
    m.coverage.output < m.requests
  );
}

type Values = Record<string, number | null>;
export function stableCapacity(
  v: Values,
  n: number | null,
  minimum: number | null,
  samples: number | null,
) {
  return n != null &&
    Number.isFinite(n) &&
    n > 0 &&
    n === minimum &&
    samples != null &&
    Number.isSafeInteger(samples) &&
    samples > 0 &&
    samples === v.successfulScrapes &&
    v.samples != null &&
    samples <= v.samples
    ? n
    : null;
}
export function memoryCapacity(v: Values) {
  const limit = stableCapacity(
    v,
    v.limitBytes,
    v.limitMinimum,
    v.memorySamples,
  );
  return limit &&
    v.memoryBytes != null &&
    v.memoryRatio != null &&
    Math.abs(v.memoryBytes / limit - v.memoryRatio) < 1e-6
    ? limit
    : null;
}
