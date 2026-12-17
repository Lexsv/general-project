import { it, expect } from "vitest";
import { renderToStaticMarkup as render } from "react-dom/server";
import { MonitoringPage, MetricsTable, LogTable } from "./monitoring-page";
import { ReportsPage } from "./reports-page";
import type { Metrics } from "../shared/monitoring";

it("starts with period controls and an explicit loading state", () => {
  const view = render(<MonitoringPage />);
  for (const text of [
    "Metrics",
    "Logs",
    "Period",
    "24h",
    "Analyze",
    "Refresh",
    "Loading monitoring data",
  ])
    expect(view).toContain(text);
});
it("distinguishes missing values, empty samples, zero receipts and rankings", () => {
  const sample: Metrics = {
    period: "1h",
    asOf: 1,
    requests: 0,
    errors: 0,
    toolCalls: null,
    toolErrors: null,
    retries: null,
    local: 0,
    cloud: 0,
    unknown: 0,
    partial: false,
    inputTokens: null,
    outputTokens: null,
    reportedUsd: null,
    estimatedUsd: null,
    p95Ms: null,
    averageMs: null,
    coverage: { priced: 0, input: 0, output: 0, timed: 0 },
    expensive: [],
    slow: [],
  };
  expect(render(<MetricsTable data={sample} />)).toContain("No events");
  expect(
    render(<MetricsTable data={{ ...sample, agentRuns: 1, eventCount: 1 }} />),
  ).toContain("Agent runs");
  const view = render(
    <MetricsTable
      data={{
        ...sample,
        requests: 1,
        reportedUsd: 0,
        slow: [{ reference: "abcd", timestamp: 1, value: 35 }],
      }}
    />,
  );
  for (const text of ["Unavailable", "$0.000000", "abcd", "35 ms"])
    expect(view).toContain(text);
});
it("renders filtered empty logs and safe text without interpreting markup", () => {
  const page = { entries: [], asOf: 1, partial: false, hasMore: false };
  expect(render(<LogTable data={page} />)).toContain("No events");
  const view = render(
    <LogTable
      data={{
        ...page,
        entries: [
          {
            timestamp: 1,
            component: "provider",
            level: "error",
            reference: "abcd",
            message: "<b>test</b>",
          },
        ],
      }}
    />,
  );
  expect(view).toContain("&lt;b&gt;test");
  expect(view).toContain("abcd");
});
it("keeps earlier Reports available next to Day 33", () => {
  const view = render(<ReportsPage />);
  for (const text of [
    "LLM Benchmark",
    "Local LLM Optimization",
    "Model Routing",
    "Day 33",
    "Monitoring &amp; AI-Assisted Troubleshooting",
    "Day 34",
    "Reliability &amp; Cost Controls",
    "Day 35",
  ])
    expect(view).toContain(text);
});

import { AnalysisCard, DetailContent } from "./monitoring-details";
import type { EventDetails } from "../shared/monitoring";

const incident = {
  timestamp: 1700000000000,
  level: "critical",
  component: "mcp",
  message: "Tool call failed",
  reference: "abcdef123456",
  eventId: "123456abcdef",
  requestId: "abcdef123456",
  operation: "tool",
  service: "backend",
  correlationId: "cafe12345678",
  category: "timeout",
  grafana:
    "http://localhost:3033/d/gp-runtime/runtime?from=1699999940000&to=1700000060000&var-service=backend",
  attempt: 2,
} as const;
const events = {
  entries: [
    incident,
    { ...incident, eventId: "aaaabbbbcccc", level: "debug" as const },
    { ...incident, eventId: "bbbbccccdddd", level: "error" as const },
    { ...incident, eventId: "ccccddddeeee", level: "info" as const },
    { ...incident, eventId: "ddddeeeeffff", level: "warning" as const },
  ],
  asOf: incident.timestamp,
  partial: false,
  hasMore: false,
};

it("makes six-column log rows focusable with only error and critical analysis icons", () => {
  const closed = render(<LogTable data={events} />);
  expect(closed.match(/<th /g)).toHaveLength(6);
  expect(
    closed.match(/<tr [^>]*tabindex="0"[^>]*aria-expanded="false"/gi),
  ).toHaveLength(5);
  expect(closed.match(/<button [^>]*aria-label="Analyze error"/g)).toHaveLength(
    2,
  );
  expect(closed.match(/data-testid="AutoAwesomeOutlinedIcon"/g)).toHaveLength(
    2,
  );
  expect(closed.match(/aria-label="Open in Grafana"/g)).toHaveLength(5);
  expect(closed.match(/target="_blank"/g)).toHaveLength(5);
  expect(closed.match(/rel="noopener noreferrer"/g)).toHaveLength(5);
  expect(closed).toContain(
    "from=1699999940000&amp;to=1700000060000&amp;var-service=backend",
  );
  expect(closed).not.toMatch(/>(Details|Hide|Analyze Error)</);
  expect(closed).not.toContain("Loading event details");
  for (const entry of events.entries) {
    const expanded = render(
      <LogTable data={events} expanded={entry.eventId} />,
    );
    expect(expanded.match(/Loading event details/g)).toHaveLength(1);
    expect(expanded).toContain(
      'aria-controls="monitoring-event-' + entry.eventId + '"',
    );
    expect(expanded).toContain('id="monitoring-event-' + entry.eventId + '"');
    expect(expanded).not.toContain("AI Error Analysis");
    expect(expanded).not.toContain("Individual analysis is available");
  }
});

it("disables duplicate analysis and scopes progress, problems and results to the active incident", () => {
  const props = {
    data: events,
    incident: incident.eventId,
    expanded: incident.eventId,
  };
  const loading = render(<LogTable {...props} busy />);
  expect(loading.match(/<button [^>]*disabled=""/g)).toHaveLength(2);
  expect(loading.match(/aria-busy="true"/g)).toHaveLength(1);
  expect(loading.match(/aria-label="Analyzing incident"/g)).toHaveLength(1);
  expect(loading).toContain("AI Error Analysis");
  const other = render(
    <LogTable {...props} busy expanded={events.entries[1].eventId} />,
  );
  expect(other).not.toContain("AI Error Analysis");
  expect(
    render(
      <LogTable
        {...props}
        failures={{ [incident.eventId]: "Analysis unavailable" }}
      />,
    ),
  ).toContain("Analysis unavailable");
  const result = {
    scope: "error" as const,
    eventId: incident.eventId,
    status: "completed" as const,
    coverage: "complete" as const,
    analyzedAt: incident.timestamp,
    provider: "ollama",
    model: "model-123456abcdef",
    matched: 1,
    partial: false,
    facts: [],
    probableCause: "Unknown",
    evidence: [],
    alternatives: "Unknown",
    confidence: "Low",
    actions: [],
    verification: [],
    missing: [],
    summary: "Tool failure",
    findings: [],
  };
  const done = render(
    <LogTable {...props} reports={{ [incident.eventId]: result }} />,
  );
  expect(done).toContain("Incident Summary");
  expect(done.indexOf("Incident Summary")).toBeLessThan(
    done.indexOf("Loading event details"),
  );
  expect(loading.indexOf("Analyzing incident")).toBeLessThan(
    loading.indexOf("Loading event details"),
  );
  expect(done).toContain("Analysis complete");
  expect(done).toContain("model-123456abcdef");
  expect(done).toContain("CheckCircleOutlineIcon");
  expect(done.match(/aria-label="Open in Grafana"/g)).toHaveLength(5);
  const restored = render(
    <LogTable
      data={{
        ...events,
        entries: [
          { ...incident, analysisStatus: "completed" },
          { ...events.entries[2], analysisStatus: "failed" },
        ],
      }}
      expanded={incident.eventId}
    />,
  );
  expect(restored).toContain("Loading saved analysis");
  expect(restored).toContain("Retry error analysis");
  expect(restored.match(/<button [^>]*disabled=""/g)).toHaveLength(1);
  expect(restored.match(/aria-label="Open in Grafana"/g)).toHaveLength(2);
  expect(done).toContain("Tool failure");
  expect(
    render(
      <LogTable
        {...props}
        expanded={events.entries[2].eventId}
        reports={{ [incident.eventId]: result }}
      />,
    ),
  ).not.toContain("Tool failure");
});
it("shows correlation and incomplete measurements without repeating the row link", () => {
  const data: EventDetails = {
    event: incident,
    partial: false,
    truncated: false,
    related: [{ ...incident, eventId: "retry", message: "Retry dispatched" }],
    infrastructure: {
      state: "partial",
      service: "backend",
      from: incident.timestamp - 60000,
      to: incident.timestamp + 60000,
      sampleSeconds: 15,
      grafana:
        "http://localhost:3033/d/gp-runtime/runtime?from=1699999940000&to=1700000060000&var-service=backend",
      values: {
        memoryRatio: 0.94,
        samples: 1,
        memoryBytes: 940,
        limitBytes: 1000,
        limitMinimum: 1000,
        successfulScrapes: 1,
        memorySamples: 1,
      },
    },
  };
  const html = render(<DetailContent data={data} />);
  for (const label of [
    "Event Details",
    "Request &amp; Response Metadata",
    "Related Events",
    "Retry dispatched",
    "Infrastructure Context",
    "94%",
    "Unavailable",
    incident.correlationId,
  ])
    expect(html).toContain(label);
  expect(html).not.toContain("Open in Grafana");
  const disabled = render(
    <DetailContent
      data={{
        ...data,
        infrastructure: {
          ...data.infrastructure,
          state: "disabled",
          grafana: null,
        },
      }}
    />,
  );
  expect(disabled).toContain("disabled");
  expect(disabled).not.toContain("Open in Grafana");
});
it("shows all fields initially and distinguishes absent, inapplicable and zero metadata", () => {
  const data: EventDetails = {
    event: { ...incident, attempt: 0, category: null, correlationId: null },
    related: [],
    partial: false,
    truncated: false,
    infrastructure: {
      state: "partial",
      service: "backend",
      from: incident.timestamp - 60000,
      to: incident.timestamp + 60000,
      sampleSeconds: 15,
      grafana: null,
      values: {
        memoryBytes: 0,
        cpuCores: 0,
        limitBytes: null,
        readBps: 0,
        writeBps: null,
      },
    },
  };
  const html = render(<DetailContent data={data} />);
  expect(html).toContain("Hide unavailable fields");
  expect(html).toContain('aria-expanded="true"');
  expect(html).toContain("Unavailable");
  expect(html).toContain("Correlation ID");
  expect(html).toContain("Error category");
  expect(html).toContain("Attempt");
  expect(html).toContain("0 MiB");
  expect(html).toContain("0 cores");
  expect(html).toContain("0 B/s");
  expect(html).toContain("Limit unavailable");
  expect(html).not.toContain('role="progressbar"');
  expect(html).not.toContain('role="img"');
  expect(html).toContain("Only part of the window or metric set was observed.");
  const populated = render(
    <DetailContent
      data={{
        ...data,
        event: { ...data.event, inputTokens: 0, usd: 0, durationMs: 0 },
      }}
    />,
  );
  expect(populated).toContain("Input tokens");
  expect(populated).toContain("Duration (ms)");
  expect(populated).toContain("$0.000000 reported");
  expect(populated).toContain("Output tokens");
  const startup = render(
    <DetailContent
      data={{
        ...data,
        event: { ...incident, operation: "listening", component: "backend" },
      }}
    />,
  );
  expect(startup).toContain("Not applicable");
  expect(startup).toContain("Unavailable");
  expect(startup).toContain("History unavailable");
});
it("renders measured capacity, throughput and availability only with valid reference data", () => {
  const infrastructure: EventDetails["infrastructure"] = {
    service: "backend",
    state: "partial",
    sampleSeconds: 15,
    from: 1000,
    to: 121000,
    grafana: null,
    expectedSamples: 8,
    history: {
      from: 1000,
      oomKills: 0,
      series: {
        readBps: [
          [31000, 2048],
          [46000, 1024],
          [106000, 0],
        ],
      },
    },
    values: {
      cpuCores: 1.5,
      cpuCapacity: 4,
      cpuMinimum: 4,
      cpuCapacitySamples: 6,
      successfulScrapes: 6,
      samples: 7,
      memoryBytes: 268435456,
      limitBytes: null,
      memoryRatio: 0.9,
      diskUsedBytes: 2 ** 30,
      diskTotalBytes: 2 ** 32,
      diskMinimum: 2 ** 32,
      diskSamples: 6,
      readySamples: 3,
      readinessSamples: 6,
      readBps: 1536,
      restarts: 0,
    },
  };
  const renderCards = () =>
    render(
      <DetailContent
        data={{
          event: incident,
          partial: false,
          related: [],
          truncated: false,
          infrastructure,
        }}
      />,
    );
  const view = renderCards();
  for (const text of [
    "1.5 cores",
    "4 cores available",
    "37.5%",
    "256 MiB",
    "Limit unavailable",
    "1 GiB",
    "4 GiB total",
    "25%",
    "1.5 KiB/s",
    "50%",
    "3 of 6 ready",
    "75% coverage",
    "7 / 8",
    "87.5% coverage",
  ])
    expect(view).toContain(text);
  expect(view).not.toContain("90%");
  expect(view.match(/role="progressbar"/g)).toHaveLength(3);
  expect(
    view.match(/MuiCircularProgress-track/g)?.length,
  ).toBeGreaterThanOrEqual(3);
  expect(view).toContain('aria-valuetext="50%"');
  expect(view).toContain("Min 0 B/s");
  expect(view).toContain("Max 2 KiB/s");
  expect(view).toContain("00:00:01");
  expect(view).toContain("00:02:01");
  expect(view).toContain("2 min");
  expect(view).toContain("3 intervals");

  expect(view).toMatch(/<path d="M[^"]*L[^"]*M/);
  infrastructure.values.cpuMinimum = 2;
  infrastructure.values.diskSamples = 4;
  expect(renderCards().match(/role="progressbar"/g)).toHaveLength(1);
  infrastructure.values.readySamples = 0;
  expect(renderCards()).toContain('aria-valuetext="0%"');
  infrastructure.values.readinessSamples = 0;
  expect(renderCards()).not.toContain('role="progressbar"');
});
it("labels filtered scope and separates hypotheses, missing evidence and recommendations", () => {
  const view = render(
    <AnalysisCard
      result={{
        scope: "filtered",
        matched: 31,
        partial: true,
        summary: "31 events",
        facts: ["1 error"],
        probableCause: "Unknown",
        evidence: ["Counter increased"],
        alternatives: "Other workload",
        confidence: "Low",
        actions: ["Check limits"],
        verification: ["Compare samples"],
        missing: ["Missing receipts"],
        findings: [],
      }}
    />,
  );
  for (const label of [
    "Filtered analysis",
    "31 events",
    "Partial data",
    "Incident Summary",
    "Observed Facts",
    "Probable Root Cause",
    "Supporting Evidence",
    "Alternative Explanations",
    "Confidence Level",
    "Recommended Actions",
    "Verification Steps",
    "Missing Information",
  ])
    expect(view).toContain(label);
});

it("uses unavailable labels for unreadable request sources and marks incomplete billing in the existing coverage cells", () => {
  const metrics: Metrics = {
    period: "1h",
    asOf: 1,
    partial: true,
    requests: null,
    errors: null,
    local: null,
    cloud: null,
    unknown: null,
    toolCalls: null,
    toolErrors: null,
    retries: null,
    fallbacks: null,
    inputTokens: null,
    outputTokens: null,
    reportedUsd: null,
    estimatedUsd: null,
    averageMs: null,
    p95Ms: null,
    expensive: [],
    slow: [],
    coverage: { input: 0, output: 0, priced: 0, timed: 0 },
  };
  const view = render(<MetricsTable data={metrics} />);
  expect(view).toContain("Unavailable");
  expect(view).not.toMatch(
    /null \/ null|0 receipts|No events|0 timed requests/,
  );
  const priced = render(
    <MetricsTable
      data={{
        ...metrics,
        requests: 2,
        errors: 0,
        cloud: 2,
        local: 0,
        unknown: 0,
        billing: "partial",
        reportedUsd: 0,
      }}
    />,
  );
  expect(priced).toContain("Partial · Provider receipts");
  expect(priced).toContain("$0.000000");
});
