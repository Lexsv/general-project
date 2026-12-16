import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

// Only a replaceable aggregate and the 100 most recent safe events leave the backend.
export function exportSnapshot(directory, { metrics, logs }) {
  const target = new DatabaseSync(join(directory, "monitoring.sqlite"));
  try {
    target.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS metrics(as_of INTEGER, requests INTEGER, errors INTEGER, retries INTEGER,
        tool_calls INTEGER, input_tokens INTEGER, output_tokens INTEGER, reported_usd REAL,
        estimated_usd REAL, average_ms REAL, p95_ms REAL, local INTEGER, cloud INTEGER, partial INTEGER);
      CREATE TABLE IF NOT EXISTS events(time_ms INTEGER, level TEXT, component TEXT, message TEXT, reference TEXT);
      DELETE FROM metrics; DELETE FROM events;`);
    const m = metrics;
    target
      .prepare("INSERT INTO metrics VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(
        m.asOf,
        m.requests,
        m.errors,
        m.retries,
        m.toolCalls,
        m.inputTokens,
        m.outputTokens,
        m.reportedUsd,
        m.estimatedUsd,
        m.averageMs,
        m.p95Ms,
        m.local,
        m.cloud,
        +(m.partial || m.billing === "partial" || m.billing === "unavailable"),
      );
    const insert = target.prepare("INSERT INTO events VALUES(?,?,?,?,?)");
    for (const e of logs.slice(0, 100))
      insert.run(e.timestamp, e.level, e.component, e.message, e.reference);
    target.exec("COMMIT");
  } finally {
    target.close();
  }
}

export function startMonitoringExport(snapshot, directory) {
  let stopped = false,
    timer,
    warned = false;
  async function refresh() {
    try {
      await snapshot("24h", Date.now(), directory);
      warned = false;
    } catch {
      if (!warned) {
        snapshot.observe?.("export");
        console.warn("Grafana snapshot unavailable.");
      }
      warned = true;
    }
    if (!stopped) timer = setTimeout(refresh, 60000).unref();
  }
  void refresh();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
