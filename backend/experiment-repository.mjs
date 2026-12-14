import { isDeepStrictEqual } from "node:util";
import { emptyExperimentWorkspace, restoreExperimentRun } from "../shared/experiment-contract.ts";
import {
  ExperimentError,
  experimentId,
  validateWorkspace,
  routingConfig,
  validateRun,
} from "./experiment-validation.mjs";
const conflict = () => {
  throw new ExperimentError(
    409,
    "Experiment changed elsewhere. Reopen it before saving.",
  );
};
const missing = () => {
  throw new ExperimentError(404, "Experiment not found.");
};
const revision = (v) => {
  if (!Number.isSafeInteger(v) || v < 0)
    throw new ExperimentError(400, "Invalid revision.");
};
const summary = (r) => ({
  id: r.id,
  name: r.name,
  revision: r.revision,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
function immutableAttempts(previous, next) {
  if (next.length < previous.length) conflict();
  for (const [i, a] of previous.entries()) {
    if (next[i].id !== a.id) conflict();
    if (a.route && ["provider","model","effective","quote"].some(k=>!isDeepStrictEqual(a.route[k],next[i].route?.[k]))) conflict();
    // A running checkpoint may acquire a final receipt. Finished provider output is immutable;
    // the existing manual assessment control may change only its verdict.
    if (a.status !== "running") {
      const { manual: _old, ...old } = a,
        { manual: _new, ...updated } = next[i];
      if (!isDeepStrictEqual(old, updated)) conflict();
    }
  }
}
export function createExperimentRepository(db) {
  db.exec("SAVEPOINT experiment_init");
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS experiments (
    id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 200),
    workspace TEXT NOT NULL CHECK(json_valid(workspace)), revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS experiment_runs (
    id TEXT PRIMARY KEY NOT NULL, experiment_id TEXT NOT NULL REFERENCES experiments(id),
    document TEXT NOT NULL CHECK(json_valid(document)), revision INTEGER NOT NULL CHECK(revision>=1),
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS experiment_runs_owner ON experiment_runs(experiment_id,created_at);
   CREATE TABLE IF NOT EXISTS experiment_run_deletions (
    id TEXT PRIMARY KEY NOT NULL, experiment_id TEXT NOT NULL REFERENCES experiments(id),
    revision INTEGER NOT NULL, deleted_at INTEGER NOT NULL);`);
    if (!db.prepare("PRAGMA table_info(experiments)").all().some(column => column.name === "strategies"))
      db.exec("ALTER TABLE experiments ADD COLUMN strategies TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(strategies))");
    // A backend restart cannot resume browser-owned execution. Persist the same
    // interrupted projection already used when opening unfinished checkpoints.
    for (const row of db
      .prepare(
        "SELECT id,document FROM experiment_runs WHERE json_extract(document,'$.busy')=1",
      )
      .all()) {
      db.prepare(
        "UPDATE experiment_runs SET document=?,revision=revision+1 WHERE id=?",
      ).run(
        JSON.stringify(restoreExperimentRun(JSON.parse(row.document))),
        row.id,
      );
    }
    db.exec("RELEASE experiment_init");
  } catch (e) {
    db.exec("ROLLBACK TO experiment_init; RELEASE experiment_init");
    throw e;
  }
  const row = (id) =>
    db.prepare("SELECT * FROM experiments WHERE id=?").get(id);
  const runRows = (id) =>
    db
      .prepare(
        "SELECT * FROM experiment_runs WHERE experiment_id=? ORDER BY created_at DESC,id",
      )
      .all(id);
  const get = (id) => {
    const r = row(id);
    if (!r) missing();
    return {
      ...summary(r),
      workspace: JSON.parse(r.workspace),
      runs: runRows(id).map((x) => ({
        revision: x.revision,
        run: restoreExperimentRun(JSON.parse(x.document)),
      })),
    };
  };
  const repository = {
    strategies() {
      return JSON.parse(row("week1-default")?.strategies ?? "{}");
    },
    saveStrategy(config, previous) {
      if (!["hybrid", "budget"].includes(config?.mode)) throw new ExperimentError(400, "Invalid strategy.");
      routingConfig(config);
      if (!row("week1-default")) repository.ensureDefault(emptyExperimentWorkspace());
      const saved = row("week1-default");
      const definitions = JSON.parse(saved.strategies);
      if (!isDeepStrictEqual(definitions[config.mode] ?? null, previous)) conflict();
      definitions[config.mode] = config;
      if (!db.prepare("UPDATE experiments SET strategies=? WHERE id=? AND strategies=?")
        .run(JSON.stringify(definitions),saved.id,saved.strategies).changes) conflict();
      return definitions;
    },
    list: () =>
      db
        .prepare("SELECT * FROM experiments ORDER BY updated_at DESC,id")
        .all()
        .map(summary),
    get,
    ensureDefault(workspace) {
      const id = "week1-default";
      return row(id)
        ? get(id)
        : repository.create(id, "Week 1 workspace", workspace);
    },
    create(id, name, workspace) {
      if (
        !experimentId(id) ||
        typeof name !== "string" ||
        !name.trim() ||
        name.trim().length > 200
      )
        throw new ExperimentError(400, "Enter a name of 1–200 characters.");
      validateWorkspace(workspace);
      const existing = row(id);
      if (existing) {
        if (
          existing.name !== name.trim() ||
          !isDeepStrictEqual(JSON.parse(existing.workspace), workspace)
        )
          conflict();
        return get(id);
      }
      const now = Date.now();
      db.prepare(
        "INSERT INTO experiments(id,name,workspace,created_at,updated_at) VALUES(?,?,?,?,?)",
      ).run(id, name.trim(), JSON.stringify(workspace), now, now);
      return get(id);
    },
    saveWorkspace(id, workspace, expected) {
      revision(expected);
      validateWorkspace(workspace);
      const r = row(id);
      if (!r) missing();
      if (isDeepStrictEqual(JSON.parse(r.workspace), workspace))
        return summary(r);
      if (r.revision !== expected) conflict();
      db.prepare(
        "UPDATE experiments SET workspace=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?",
      ).run(JSON.stringify(workspace), Date.now(), id, expected);
      return summary(row(id));
    },
    saveRun(experiment, id, run, expected) {
      revision(expected);
      validateRun(run);
      if (run.id !== id) throw new ExperimentError(400, "Run ID mismatch.");
      if (!row(experiment)) missing();
      if (
        db.prepare("SELECT 1 FROM experiment_run_deletions WHERE id=?").get(id)
      )
        conflict();
      const old = db
        .prepare("SELECT * FROM experiment_runs WHERE id=?")
        .get(id);
      if (old && old.experiment_id !== experiment) conflict();
      for (const [i, r] of run.results.entries())
        if (!isDeepStrictEqual(r.expert, run.snapshot.experts[i])) conflict();
      if (old) {
        const previous = JSON.parse(old.document);
        if (isDeepStrictEqual(previous, run)) return { revision: old.revision };
        if (
          old.revision !== expected ||
          !isDeepStrictEqual(previous.snapshot, run.snapshot) ||
          previous.started !== run.started ||
          previous.results.length !== run.results.length
        )
          conflict();
        if (previous.routingResult && (!run.routingResult ||
          !isDeepStrictEqual(previous.routingResult.decisions,run.routingResult.decisions.slice(0,previous.routingResult.decisions.length)) ||
          (previous.routingResult.reason !== undefined && !isDeepStrictEqual(previous.routingResult,run.routingResult)))) conflict();
        previous.results.forEach((r, i) => {
          if (r.id !== run.results[i].id) conflict();
          if (previous.snapshot.routing && (previous.routingResult?.reason || previous.interrupted) &&
              r.attempts.length!==run.results[i].attempts.length) conflict();
          immutableAttempts(r.attempts, run.results[i].attempts);
        });
        immutableAttempts(previous.evaluations, run.evaluations);
      } else if (expected !== 0) conflict();
      const now = Date.now();
      db.prepare(
        `INSERT INTO experiment_runs(id,experiment_id,document,revision,created_at,updated_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET document=excluded.document,revision=excluded.revision,updated_at=excluded.updated_at`,
      ).run(
        id,
        experiment,
        JSON.stringify(run),
        (old?.revision ?? 0) + 1,
        old?.created_at ?? now,
        now,
      );
      db.prepare("UPDATE experiments SET updated_at=? WHERE id=?").run(
        now,
        experiment,
      );
      return { revision: (old?.revision ?? 0) + 1 };
    },
    deleteRun(experiment, id, expected) {
      revision(expected);
      if (!row(experiment)) missing();
      const old = db
        .prepare("SELECT * FROM experiment_runs WHERE id=? AND experiment_id=?")
        .get(id, experiment);
      if (!old) {
        const deleted = db
          .prepare(
            "SELECT * FROM experiment_run_deletions WHERE id=? AND experiment_id=?",
          )
          .get(id, experiment);
        if (deleted?.revision === expected) return { deleted: true };
        missing();
      }
      if (old.revision !== expected) conflict();
      if (JSON.parse(old.document).busy)
        throw new ExperimentError(
          409,
          "Active or unrecovered run cannot be deleted.",
        );
      db.prepare("INSERT INTO experiment_run_deletions VALUES(?,?,?,?)").run(
        id,
        experiment,
        old.revision,
        Date.now(),
      );
      db.prepare(
        "DELETE FROM experiment_runs WHERE id=? AND experiment_id=?",
      ).run(id, experiment);
      db.prepare("UPDATE experiments SET updated_at=? WHERE id=?").run(
        Date.now(),
        experiment,
      );
      return { deleted: true };
    },
    clearRuns(id, expected) {
      if (!row(id)) missing();
      const rows = runRows(id),
        versions = Object.fromEntries(rows.map((r) => [r.id, r.revision]));
      if (!isDeepStrictEqual(versions, expected)) {
        // Lost acknowledgement: accept only an exact set of previously deleted revisions.
        if (
          rows.length ||
          !expected ||
          typeof expected !== "object" ||
          Array.isArray(expected) ||
          !Object.entries(expected).every(
            ([key, value]) =>
              db
                .prepare(
                  "SELECT revision FROM experiment_run_deletions WHERE id=? AND experiment_id=?",
                )
                .get(key, id)?.revision === value,
          )
        )
          conflict();
      }
      if (rows.some((r) => JSON.parse(r.document).busy))
        throw new ExperimentError(
          409,
          "Active or unrecovered runs cannot be deleted.",
        );
      for (const r of rows) repository.deleteRun(id, r.id, r.revision);
      return { cleared: true };
    },
  };
  for (const name of [
    "create",
    "ensureDefault",
    "saveWorkspace",
    "saveRun",
    "deleteRun",
    "clearRuns",
  ]) {
    const operation = repository[name];
    repository[name] = (...args) => {
      db.exec("SAVEPOINT experiment_write");
      try {
        const value = operation(...args);
        db.exec("RELEASE experiment_write");
        return value;
      } catch (error) {
        db.exec("ROLLBACK TO experiment_write; RELEASE experiment_write");
        throw error;
      }
    };
  }
  return repository;
}
