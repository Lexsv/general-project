import { Worker, parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { exportSnapshot } from "./monitoring-export.mjs";
import { monitoringSnapshot } from "./monitoring.mjs";

// File-backed scans run outside the application event loop, with read-only access to application data.
if (parentPort && workerData?.monitoring) {
  const { path, period, asOf, directory, runtime } = workerData;
  const source = new DatabaseSync(path, { readOnly: true });
  let snapshot;
  try {
    source.exec("BEGIN");
    snapshot = monitoringSnapshot(source, period, asOf, runtime);
  } finally {
    source.close();
  }
  if (directory) exportSnapshot(directory, snapshot);
  parentPort.postMessage(directory ? null : snapshot);
}

export function monitoringReader(db) {
  let active = 0;
  const runtime = [];
  const snapshot = async (period, asOf = Date.now(), directory) => {
    const path = db.location();
    if (!path) {
      const data = monitoringSnapshot(db, period, asOf, runtime);
      return directory ? exportSnapshot(directory, data) : data;
    }
    if (active >= 2) throw Error("Monitoring busy");
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { monitoring: true, path, period, asOf, directory, runtime },
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    });
    active++;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(Error("Monitoring timeout")), 8000);
        worker.once("message", resolve);
        worker.once("error", reject);
        worker.once("exit", () => reject(Error("Monitoring stopped")));
      });
    } finally {
      clearTimeout(timer);
      await worker.terminate();
      active--;
    }
  };
  snapshot.observe = (kind) => {
    if (runtime.length >= 128) runtime.shift();
    runtime.push({ kind, timestamp: Date.now(), id: crypto.randomUUID() });
  };
  return snapshot;
}
