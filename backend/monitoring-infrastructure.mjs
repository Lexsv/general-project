import { memoryCapacity, stableCapacity } from "../shared/monitoring.ts";
// Server-owned expressions only. Neither an HTTP caller nor a tool can supply PromQL or a URL.
const signals = {
  memoryRatio: ["max_over_time", "gp_memory_limit_ratio"],
  memoryBytes: ["max_over_time", "gp_memory_bytes"],
  limitBytes: ["max_over_time", "gp_memory_limit_bytes"],
  cpuCores: ["rate", "gp_cpu_seconds_total"],
  restarts: ["changes", "gp_process_start_seconds"],
  oom: ["increase", "gp_oom_kills_total"],
  diskRatio: ["max_over_time", "gp_disk_used_ratio"],
  readBps: ["rate", "gp_read_bytes_total"],
  writeBps: ["rate", "gp_write_bytes_total"],
  receivedBps: ["rate", "gp_received_bytes_total"],
  sentBps: ["rate", "gp_sent_bytes_total"],
  health: ["min_over_time", "gp_backend_ready"],
  scrape: ["min_over_time", "up"],
  samples: ["count_over_time", "up"],
  memorySamples: ["count_over_time", "gp_memory_limit_ratio"],
  oomSamples: ["count_over_time", "gp_oom_kills_total"],
  processSamples: ["count_over_time", "gp_process_start_seconds"],
  readySamples: ["sum_over_time", "gp_backend_ready"],
  readinessSamples: ["count_over_time", "gp_backend_ready"],
  successfulScrapes: ["sum_over_time", "up"],
  cpuCapacity: ["max_over_time", "gp_cpu_capacity_cores"],
  cpuMinimum: ["min_over_time", "gp_cpu_capacity_cores"],
  cpuCapacitySamples: ["count_over_time", "gp_cpu_capacity_cores"],
  limitMinimum: ["min_over_time", "gp_memory_limit_bytes"],
  diskUsedBytes: ["max_over_time", "gp_disk_used_bytes"],
  diskTotalBytes: ["max_over_time", "gp_disk_total_bytes"],
  diskMinimum: ["min_over_time", "gp_disk_total_bytes"],
  diskSamples: ["count_over_time", "gp_disk_total_bytes"],
};
const blank = () =>
  Object.fromEntries(Object.keys(signals).map((k) => [k, null]));
const sampleSeconds = 15;

function dashboard(origin, from, to, service) {
  try {
    const base = new URL(origin);
    if (
      origin !== base.origin ||
      (base.protocol !== "https:" &&
        !(
          base.protocol === "http:" &&
          ["127.0.0.1", "localhost"].includes(base.hostname)
        ))
    )
      return null;
    const backend = service === "backend";
    const url = new URL(
      backend ? "/d/gp-runtime/runtime" : "/d/gp-day33/monitoring",
      base,
    );
    url.search = new URLSearchParams(
      backend ? { from, to, "var-service": service } : { from, to },
    );
    return url.href;
  } catch {
    return null;
  }
}

async function promRequest(fetcher, expression, to) {
  const url = new URL("http://prometheus:9090/api/v1/query");
  url.search = new URLSearchParams({
    query: expression,
    time: String(to / 1000),
    timeout: "2s",
    limit: "32",
  });
  const res = await fetcher(url, {
    redirect: "error",
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok || !res.body) throw Error("Unavailable");
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    if ((size += chunk.length) > 65536) throw Error("Oversize response");
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString());
  return body;
}

async function query(fetcher, from, to) {
  const interval = to - from + "ms";
  const expressions = Object.entries(signals).map(
    ([key, [fn, name]]) =>
      `label_replace(${fn}(${name}{job="day33",service="backend"}[${interval}]),"signal","${key}","service","backend")`,
  );
  const body = await promRequest(fetcher, expressions.join(" or "), to);
  if (body.status !== "success" || body.data?.resultType !== "vector")
    throw Error("Invalid response");
  const values = blank(),
    seen = new Set();
  for (const row of body.data.result) {
    const key = row.metric?.signal;
    if (
      row.metric?.service !== "backend" ||
      row.metric?.job !== "day33" ||
      !Object.hasOwn(signals, key)
    )
      continue;
    if (seen.has(key)) throw Error("Ambiguous service");
    seen.add(key);
    if (
      !Array.isArray(row.value) ||
      !Number.isFinite(row.value[0]) ||
      Math.abs(row.value[0] - to / 1000) > 1 ||
      typeof row.value[1] !== "string" ||
      !row.value[1].trim()
    )
      continue;
    const n = Number(row.value[1]);
    if (
      (key.endsWith("Samples") ||
        ["samples", "successfulScrapes", "restarts"].includes(key)) &&
      !Number.isSafeInteger(n)
    )
      continue;
    if (["health", "scrape"].includes(key) && n !== 0 && n !== 1) continue;
    if (Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER)
      values[key] = n;
  }
  if (!(values.processSamples >= 2)) values.restarts = null;
  if (values.readySamples > values.readinessSamples) values.readySamples = null;
  if (values.successfulScrapes > values.samples)
    values.successfulScrapes = null;
  return { values, warnings: !!body.warnings?.length };
}

// Range vectors preserve scrape timestamps. No synthetic points across missing
// scrapes or counter resets. Only expanded events need this additional read.
const counters = {
  gp_read_bytes_total: "readBps",
  gp_write_bytes_total: "writeBps",
  gp_received_bytes_total: "receivedBps",
  gp_sent_bytes_total: "sentBps",
  gp_oom_kills_total: "oom",
};
async function historyQuery(fetcher, from, to) {
  const start = Math.max(from, to - 30 * 60000);
  const names = Object.keys(counters).join("|");
  const body = await promRequest(
    fetcher,
    `{job="day33",service="backend",__name__=~"${names}"}[${to - start}ms]`,
    to,
  );
  if (body.status !== "success" || body.data?.resultType !== "matrix")
    throw Error("Invalid history");
  const series = {},
    seen = new Set();
  let oomKills = null;
  let complete = start === from && !body.warnings?.length;
  const observations = {};
  for (const { metric, values } of body.data.result) {
    if (
      metric?.job !== "day33" ||
      metric.service !== "backend" ||
      !Object.hasOwn(counters, metric.__name__)
    )
      continue;
    const key = counters[metric.__name__];
    if (seen.has(key) || !Array.isArray(values) || values.length > 122)
      throw Error("Ambiguous history");
    seen.add(key);
    const points = [];
    let previous,
      reset = false;
    for (const [time, raw] of values) {
      const at = Math.round(time * 1000),
        n = Number(raw);
      if (
        !Number.isFinite(time) ||
        at <= start ||
        at > to ||
        (previous && previous.at >= at) ||
        typeof raw !== "string" ||
        !raw.trim() ||
        !Number.isSafeInteger(n) ||
        n < 0
      )
        throw Error("Invalid sample");
      if (previous) {
        const elapsed = at - previous.at,
          delta = n - previous.n;
        if (delta < 0) reset = true;
        if (delta >= 0 && elapsed <= sampleSeconds * 1500)
          points.push([at, (delta * 1000) / elapsed]);
      }
      previous = { at, n };
    }
    observations[key] = values.length;
    if (
      values.length <
        Math.max(2, Math.floor((to - from) / (sampleSeconds * 1000))) ||
      reset ||
      points.length !== values.length - 1 ||
      values[0][0] * 1000 - start > sampleSeconds * 1500 ||
      to - previous.at > sampleSeconds * 1500
    )
      complete = false;
    if (key === "oom") {
      if (start === from && values.length >= 2 && !reset)
        oomKills = previous.n - Number(values[0][1]);
    } else if (points.length) series[key] = points;
  }
  return {
    from: start,
    series,
    oomKills,
    observations,
    complete: complete && seen.size === Object.keys(counters).length,
  };
}

export function observationWindow(
  { start, end, service, period = false },
  { windowSeconds, grafanaOrigin } = {},
) {
  const margin =
    (Number.isInteger(windowSeconds) &&
    windowSeconds >= 15 &&
    windowSeconds <= 300
      ? windowSeconds
      : 60) * 1000;
  const from = Math.floor(start - (period ? 0 : margin)),
    to = Math.ceil(end + (period ? 0 : margin));
  const valid =
    Number.isSafeInteger(from) &&
    Number.isSafeInteger(to) &&
    from >= 0 &&
    to > from &&
    to - from <= 31 * 86400000;
  return {
    from,
    to,
    valid,
    grafana: valid ? dashboard(grafanaOrigin, from, to, service) : null,
  };
}

export function infrastructureReader({
  enabled = false,
  windowSeconds = 60,
  grafanaOrigin,
  fetcher = fetch,
} = {}) {
  const cache = new Map();
  let active = 0;
  function cached(key, load) {
    const now = Date.now();
    if (cache.get(key)?.until > now) return cache.get(key).data;
    if (active >= 3) return null;
    active++;
    const data = load()
      .catch(() => null)
      .finally(() => active--);
    if (cache.size >= 32) cache.delete(cache.keys().next().value);
    cache.set(key, { until: now + 10000, data });
    return data;
  }
  return async ({ start, end, service, period = false, history = false }) => {
    const { from, to, grafana, valid } = observationWindow(
      { start, end, service, period },
      { windowSeconds, grafanaOrigin },
    );
    const context = {
      from,
      to,
      service,
      sampleSeconds,
      grafana: service === "backend" ? grafana : null,
      state: enabled ? "unavailable" : "disabled",
      values: blank(),
    };
    if (!enabled || service !== "backend" || !valid) return context;
    const key = from + "/" + to;
    const aggregate = await cached(key, () => query(fetcher, from, to));
    const values = aggregate?.values;
    const count = values?.samples;
    if (!count) return context;
    const expected = (to - from) / (sampleSeconds * 1000);
    const readings = history
      ? await cached("history/" + key, () => historyQuery(fetcher, from, to))
      : null;
    const detail =
      readings && Object.values(readings.observations).some((n) => n !== count)
        ? { ...readings, complete: false }
        : readings;
    const complete =
      !aggregate.warnings &&
      count >= Math.max(2, Math.floor(expected)) &&
      count <= Math.ceil(expected) &&
      values.successfulScrapes === count &&
      values.processSamples === count &&
      memoryCapacity(values) != null &&
      stableCapacity(
        values,
        values.cpuCapacity,
        values.cpuMinimum,
        values.cpuCapacitySamples,
      ) != null &&
      stableCapacity(
        values,
        values.diskTotalBytes,
        values.diskMinimum,
        values.diskSamples,
      ) != null &&
      values.memorySamples === count &&
      values.cpuCapacitySamples === count &&
      values.diskSamples === count &&
      values.readinessSamples === count &&
      values.oomSamples === count &&
      Object.values(values).every((n) => n !== null) &&
      values.scrape === 1 &&
      to <= Date.now() &&
      (!history || detail?.complete);
    return {
      ...context,
      state: complete ? "available" : "partial",
      values,
      ...(history && {
        history: detail,
        expectedSamples: Number.isInteger(expected) ? expected : null,
      }),
    };
  };
}
