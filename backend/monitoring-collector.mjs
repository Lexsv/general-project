import { readFile, statfs } from "node:fs/promises";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

const started = Math.floor(Date.now() / 1000 - process.uptime());
const group = "/sys/fs/cgroup/";
const number = (text) => (/^\d+$/.test(text) ? Number(text) : undefined);
function field(text, key) {
  return number(
    text
      ?.split("\n")
      .find((line) => line.startsWith(key + " "))
      ?.split(/\s+/)[1],
  );
}

// The effective CPU set is the scheduling ceiling, not reserved processing power.
function capacity(cpuMax, cpuSet) {
  const [quota, period] = cpuMax?.split(/\s+/) ?? [];
  const budget = quota === "max" ? Infinity : number(quota) / number(period);
  if (!(budget > 0) || !number(period)) return undefined;
  if (
    !cpuSet ||
    !Number.isSafeInteger(number(period)) ||
    (quota !== "max" && !Number.isSafeInteger(number(quota)))
  )
    return undefined;
  let count = 0,
    previous = -1;
  for (const part of cpuSet.split(",")) {
    if (!/^\d+(-\d+)?$/.test(part)) return undefined;
    const [start, end = start] = part.split("-").map(Number);
    if (!Number.isSafeInteger(end) || start <= previous || end < start)
      return undefined;
    count += end - start + 1;
    previous = end;
  }
  return Math.min(count, budget);
}

// Only the backend's private Linux cgroup and network namespace, plus kernel-wide CPU and memory.
// No container API, host mounts, host PIDs or dynamic labels.
export async function collectRuntime({
  read = readFile,
  filesystem = statfs,
  probe = fetch,
  directory,
} = {}) {
  const samples = [];
  function add(name, value) {
    if (Number.isFinite(value) && value >= 0)
      samples.push("gp_" + name + " " + value);
  }
  const [
    current,
    maximum,
    events,
    cpu,
    io,
    net,
    stat,
    mem,
    self,
    cpuMax,
    cpuSet,
  ] = await Promise.all(
    [
      "memory.current",
      "memory.max",
      "memory.events",
      "cpu.stat",
      "io.stat",
      "/proc/net/dev",
      "/proc/stat",
      "/proc/meminfo",
      "/proc/self/cgroup",
      "cpu.max",
      "cpuset.cpus.effective",
    ].map(async (file) => {
      try {
        return (
          await read(file.startsWith("/") ? file : group + file, "utf8")
        ).trim();
      } catch {
        return undefined;
      }
    }),
  );
  add("process_start_seconds", started);
  if (self === "0::/") {
    const used = number(current),
      limit = number(maximum);
    add("memory_bytes", used);
    add("memory_limit_bytes", limit);
    if (limit) add("memory_limit_ratio", used / limit);
    add("oom_kills_total", field(events, "oom_kill"));
    add("cpu_capacity_cores", capacity(cpuMax, cpuSet));
    add("cpu_seconds_total", field(cpu, "usage_usec") / 1e6);
    for (const [name, key] of [
      ["read", "rbytes"],
      ["write", "wbytes"],
    ]) {
      const values = io
        ?.split(/\s+/)
        .filter((s) => s.startsWith(key + "="))
        .map((s) => number(s.split("=")[1]));
      if (values?.length)
        add(
          name + "_bytes_total",
          values.reduce((a, b) => a + b, 0),
        );
    }
  }
  const interfaces = net
    ?.split("\n")
    .slice(2)
    .map((s) => s.trim().split(/[:\s]+/))
    .filter((parts) => parts[0] !== "lo" && parts.length === 17);
  if (interfaces?.length) {
    for (const [name, i] of [
      ["received", 1],
      ["sent", 9],
    ])
      add(
        name + "_bytes_total",
        interfaces.reduce((n, row) => n + number(row[i]), 0),
      );
  }
  const ticks = stat?.split("\n")[0].split(/\s+/).slice(1, 9).map(Number);
  if (ticks?.length === 8) {
    add(
      "kernel_cpu_ticks_total",
      ticks.reduce((a, b) => a + b),
    );
    add("kernel_idle_ticks_total", ticks[3] + ticks[4]);
  }
  const total = field(mem, "MemTotal:");
  if (total)
    add("kernel_memory_used_ratio", 1 - field(mem, "MemAvailable:") / total);
  try {
    const fs = await filesystem("/app/data");
    if (fs.blocks > 0 && fs.bfree >= 0 && fs.bfree <= fs.blocks) {
      add("disk_used_ratio", 1 - fs.bfree / fs.blocks);
      if (fs.bsize > 0) {
        add("disk_used_bytes", (fs.blocks - fs.bfree) * fs.bsize);
        add("disk_total_bytes", fs.blocks * fs.bsize);
      }
    }
  } catch {}
  try {
    const health = await probe("http://127.0.0.1:3018/api/health", {
      redirect: "error",
      signal: AbortSignal.timeout(1000),
    });
    add(
      "backend_ready",
      health.ok && (await health.json()).applicationReady === true ? 1 : 0,
    );
  } catch {
    add("backend_ready", 0);
  }
  if (directory) {
    let db;
    try {
      db = new DatabaseSync(join(directory, "monitoring.sqlite"), {
        readOnly: true,
      });
      const row = db
        .prepare("SELECT requests,errors,p95_ms,as_of,partial FROM metrics")
        .get();
      if (row && Date.now() - row.as_of < 120000)
        for (const k of ["requests", "errors", "p95_ms", "partial"])
          add("application_24h_" + k, row[k]);
    } catch {
    } finally {
      db?.close();
    }
  }
  return samples.join("\n") + "\n";
}

export function startCollector(backend, directory) {
  let pending;
  const server = createServer(async (req, res) => {
    if (req.method !== "GET" || req.url !== "/metrics")
      return res.writeHead(404).end();
    try {
      pending ??= collectRuntime({ directory }).finally(() => {
        pending = undefined;
      });
      const body = await pending;
      res
        .writeHead(200, {
          "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
        })
        .end(body);
    } catch {
      res.writeHead(503).end();
    }
  });
  server.on("error", () => console.warn("Runtime collector unavailable."));
  server.listen(9108, "0.0.0.0");
  backend.once("close", () => server.close());
}
