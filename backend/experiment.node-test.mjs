import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { join } from "node:path";
import { createExperimentRepository } from "./experiment-repository.mjs";
import { createSessionServer } from "../tests/admin-server.mjs";
import { workspace, run } from "./fixtures/experiment.mjs";

test("additive migration, isolated experiments, idempotent saves and immutable snapshots", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE existing(value TEXT); INSERT INTO existing VALUES('keep'); PRAGMA foreign_keys=ON",
  );
  try {
    const repo = createExperimentRepository(db),
      w = workspace();
    repo.create("first", "First", w);
    repo.create("second", "Second", workspace());
    assert.equal(repo.create("first", "First", w).revision, 1);
    assert.equal(repo.list().length, 2);
    const r = run();
    assert.equal(repo.saveRun("first", r.id, r, 0).revision, 1);
    assert.equal(repo.saveRun("first", r.id, r, 0).revision, 1);
    assert.throws(() => repo.saveRun("second", r.id, r, 0), { status: 409 });
    assert.equal(repo.get("second").runs.length, 0);
    w.experts[0].model = "new-model";
    w.experts[0].parameters[0].value = "true";
    w.tasks[0].reference = "Edited reference";
    repo.saveWorkspace("first", w, 1);
    assert.equal(repo.get("first").workspace.experts[0].model, "new-model");
    assert.deepEqual(repo.get("first").runs[0].run, r);
    const forged = structuredClone(r);
    forged.snapshot.experts[0].model = "new-model";
    forged.results[0].expert.model = "new-model";
    assert.throws(() => repo.saveRun("first", r.id, forged, 1), {
      status: 409,
    });
    const lost = structuredClone(r);
    lost.results[0].attempts = [];
    assert.throws(() => repo.saveRun("first", r.id, lost, 1), { status: 409 });
    const retry = structuredClone(r);
    retry.results[0].attempts.push({
      ...retry.results[0].attempts[0],
      id: "retry",
      status: "failed",
      text: "",
      error: "Synthetic failure",
    });
    repo.saveRun("first", r.id, retry, 1);
    assert.throws(() => repo.saveRun("first", r.id, r, 1), { status: 409 });
    assert.throws(() => repo.saveWorkspace("first", workspace(), 1), {
      status: 409,
    });
    assert.throws(() => repo.clearRuns("first", { "run-one": 1 }), {
      status: 409,
    });
    repo.clearRuns("second", {});
    assert.equal(repo.get("first").runs.length, 1);
    assert.equal(
      createExperimentRepository(db).get("first").runs[0].revision,
      2,
    );
    assert.equal(db.prepare("SELECT value FROM existing").get().value, "keep");
  } finally {
    db.close();
  }
});
test("unfinished work restores explicitly without losing completed attempts or inventing usage", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = createExperimentRepository(db);
    repo.create("first", "First", workspace());
    const r = run();
    r.busy = true;
    delete r.ended;
    r.results[0].attempts.push({
      id: "pending",
      status: "running",
      text: "partial",
      ms: 10,
      usage: { input: 8 },
    });
    r.evaluationStatus = "pending";
    repo.saveRun("first", r.id, r, 0);
    const restored = repo.get("first").runs[0].run;
    assert.equal(restored.busy, false);
    assert.equal(restored.interrupted, true);
    assert.deepEqual(restored.results[0].attempts[0], r.results[0].attempts[0]);
    assert.equal(restored.results[0].attempts[1].status, "incomplete");
    assert.equal(restored.results[0].attempts[1].usage.output, undefined);
    assert.equal(restored.ended, undefined);
    repo.saveRun("first", r.id, restored, 1);
    assert.equal(repo.get("first").runs[0].run.interrupted, true);
  } finally {
    db.close();
  }
});
test("validates persisted public contracts and sanitizes execution diagnostics", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = createExperimentRepository(db);
    repo.create("first", "First", workspace());
    for (const edit of [
      (w) => (w.apiKey = "synthetic"),
      (w) => (w.experts[0].apiKey = "synthetic"),
      (w) =>
        w.experts[0].parameters.push({
          id: "s",
          key: "authorization",
          value: "synthetic",
          enabled: true,
        }),
    ]) {
      const w = workspace();
      edit(w);
      assert.throws(() => repo.saveWorkspace("first", w, 1), { status: 400 });
    }
    const r = run();
    r.results[0].attempts[0].timing.generationMs = -1;
    assert.throws(() => repo.saveRun("first", r.id, r, 0), { status: 400 });
    const safe = run();
    safe.results[0].attempts[0].executionParameters.headers = {
      authorization: "synthetic-private",
    };
    safe.results[0].attempts[0].failure = {
      category: "service",
      summary: "authorization=synthetic-private",
    };
    repo.saveRun("first", safe.id, safe, 0);
    assert(!JSON.stringify(repo.get("first")).includes("synthetic-private"));
    assert.throws(() => repo.get("unknown"), { status: 404 });
  } finally {
    db.close();
  }
});
test("REST workspace and sequential complete/failed reports survive backend restart; cross-origin requests are rejected", async () => {
  const dir = await mkdtemp(join(tmpdir(), "d26-experiment-http-"));
  const database = join(dir, "test.sqlite");
  let server,
    denied = 0;
  const deny = () => {
    denied++;
    throw Error("No inference");
  };
  const start = async () => {
    server = createSessionServer(database, {
      fetcher: deny,
      ollamaFetch: deny,
      credentialStore: { read: deny, status: deny },
      vectorStore: deny,
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return "http://127.0.0.1:" + server.address().port;
  };
  const stop = async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  };
  let base = await start();
  const api = async (path = "", method = "GET", body) => {
    const r = await fetch(base + "/api/experiments" + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Day18-UI": "experiments",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: r.status, body: await r.json() };
  };
  try {
    assert.equal(
      (
        await api("", "POST", {
          id: "fixture",
          name: "Persistence fixture",
          workspace: workspace(),
        })
      ).status,
      201,
    );
    const first = run();
    assert.equal(
      (
        await api("/fixture/runs/" + first.id, "PUT", {
          run: first,
          expectedRevision: 0,
        })
      ).status,
      200,
    );
    const before = await api("/fixture");
    await stop();
    base = await start();
    assert.deepEqual((await api("/fixture")).body, before.body);
    const second = run("run-two");
    second.results[0].attempts[0].status = "failed";
    second.results[0].attempts[0].text = "";
    second.results[0].attempts[0].error = "Synthetic failed response";
    second.evaluationStatus = "skipped";
    second.evaluations = [];
    assert.equal(
      (
        await api("/fixture/runs/" + second.id, "PUT", {
          run: second,
          expectedRevision: 0,
        })
      ).status,
      200,
    );
    assert.equal((await api("/fixture")).body.runs.length, 2);
    assert.equal(
      (
        await api("", "POST", {
          id: "other",
          name: "Isolated",
          workspace: workspace(),
        })
      ).status,
      201,
    );
    assert.equal((await api("/other")).body.runs.length, 0);
    const automatic = await api("/default", "POST", { workspace: workspace() });
    assert.equal(automatic.status, 200);
    assert.equal(
      (await api("/default", "POST", { workspace: workspace() })).body.id,
      automatic.body.id,
    );
    const originalWorkspace = before.body.workspace;
    assert.equal(
      (
        await api("/fixture/runs/" + first.id, "DELETE", {
          expectedRevision: 1,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await api("/fixture/runs/" + first.id, "PUT", {
          run: first,
          expectedRevision: 0,
        })
      ).status,
      409,
    );
    await stop();
    base = await start();
    assert.equal((await api("/fixture")).body.runs.length, 1);
    assert.deepEqual((await api("/fixture")).body.workspace, originalWorkspace);
    assert.equal(
      (
        await api("/fixture/runs", "DELETE", {
          expectedRevisions: { "run-two": 1 },
        })
      ).status,
      200,
    );
    assert.equal((await api("/fixture")).body.runs.length, 0);
    assert.equal(
      (
        await api("/fixture/runs/" + first.id, "PUT", {
          run: first,
          expectedRevision: 1,
        })
      ).status,
      409,
    );

    assert.equal(
      (
        await fetch(base + "/api/experiments", {
          headers: { Origin: "http://evil.test", "X-Day18-UI": "experiments" },
        })
      ).status,
      403,
    );
    assert.equal((await fetch(base + "/api/experiments")).status, 403);
    assert.equal(
      (
        await api("/fixture", "PUT", {
          workspace: { ...workspace(), unexpected: 1 },
          expectedRevision: 1,
        })
      ).status,
      400,
    );
    assert.equal(denied, 0);
  } finally {
    await stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("automatic workspace reuses persisted configuration and deletion is isolated, revisioned and permanent", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = createExperimentRepository(db),
      original = repo.ensureDefault(workspace());
    const edited = workspace();
    edited.tasks[0].question = "Edited task";
    repo.saveWorkspace(original.id, edited, 1);
    assert.equal(
      repo.ensureDefault(workspace()).workspace.tasks[0].question,
      "Edited task",
    );
    assert.equal(repo.list().length, 1);
    repo.create("other", "Other", workspace());
    const a = run("a"),
      b = run("b"),
      c = run("c");
    repo.saveRun(original.id, a.id, a, 0);
    repo.saveRun(original.id, b.id, b, 0);
    repo.saveRun("other", c.id, c, 0);
    assert.throws(() => repo.deleteRun("other", "a", 1), { status: 404 });
    assert.throws(() => repo.deleteRun(original.id, "a", 2), { status: 409 });
    repo.deleteRun(original.id, "a", 1);
    repo.deleteRun(original.id, "a", 1);
    for (const revision of [0, 1])
      assert.throws(() => repo.saveRun(original.id, "a", a, revision), {
        status: 409,
      });
    assert.deepEqual(
      repo.get(original.id).runs.map((r) => r.run),
      [b],
    );
    assert.deepEqual(
      repo.get("other").runs.map((r) => r.run),
      [c],
    );
    assert.deepEqual(repo.get(original.id).workspace, edited);
    assert.throws(() => repo.clearRuns(original.id, { a: 1, b: 1 }), {
      status: 409,
    });
    assert.equal(repo.get(original.id).runs.length, 1);
    repo.clearRuns(original.id, { b: 1 });
    repo.clearRuns(original.id, { b: 1 });
    const reopened = createExperimentRepository(db);
    assert.equal(reopened.get(original.id).runs.length, 0);
    assert.throws(() => reopened.saveRun(original.id, "b", b, 0), {
      status: 409,
    });
    assert.equal(reopened.get("other").runs.length, 1);
  } finally {
    db.close();
  }
});
test("active runs block deletion and atomic clear; restart preserves partial results and permits explicit deletion", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = createExperimentRepository(db);
    repo.create("one", "One", workspace());
    const a = run("done"),
      b = run("active");
    b.busy = true;
    b.results[0].attempts.push({
      id: "partial",
      status: "running",
      text: "Partial text",
      ms: 10,
      usage: { input: 4 },
    });
    repo.saveRun("one", a.id, a, 0);
    repo.saveRun("one", b.id, b, 0);
    assert.throws(() => repo.deleteRun("one", "active", 1), { status: 409 });
    assert.throws(() => repo.clearRuns("one", { done: 1, active: 1 }), {
      status: 409,
    });
    assert.equal(repo.get("one").runs.length, 2);
    const restarted = createExperimentRepository(db),
      saved = restarted.get("one").runs.find((r) => r.run.id === "active");
    assert.equal(saved.revision, 2);
    assert.equal(saved.run.interrupted, true);
    assert.equal(saved.run.results[0].attempts[1].text, "Partial text");
    assert.equal(saved.run.results[0].attempts[1].usage.input, 4);
    assert.throws(() => restarted.saveRun("one", b.id, b, 1), { status: 409 });
    restarted.deleteRun("one", "active", 2);
    assert.deepEqual(restarted.get("one").runs[0].run, a);
  } finally {
    db.close();
  }
});
test("timeout diagnostics retain finite limits, partial output and native metrics; invalid limits are rejected", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const repo = createExperimentRepository(db);
    repo.create("one", "One", workspace());
    const r = run("timeout");
    Object.assign(r.results[0].attempts[0], {
      status: "timed-out",
      text: "Partial answer",
      failure: { category: "timeout", summary: "Timed out", timeoutMs: 37000 },
    });
    repo.saveRun("one", r.id, r, 0);
    assert.deepEqual(createExperimentRepository(db).get("one").runs[0].run, r);
    for (const limit of [NaN, Infinity, -1, 0, "37000"]) {
      const bad = run("invalid");
      bad.results[0].attempts[0].failure = {
        category: "timeout",
        summary: "Timed out",
        timeoutMs: limit,
      };
      assert.throws(() => repo.saveRun("one", bad.id, bad, 0), { status: 400 });
    }
  } finally {
    db.close();
  }
});

test("central routing definitions survive reopening and isolate modes, settings conflicts and historical runs", async () => {
  const dir=await mkdtemp(join(tmpdir(),"strategy-settings-"));
  const file=join(dir,"test.db");
  let db=new DatabaseSync(file);
  try {
    let repo=createExperimentRepository(db);
    const historical=run();
    repo.create("existing","Existing experiment",workspace());
    repo.saveRun("existing",historical.id,historical,0);
    const base={provider:"fixture",model:"primary",maxTokens:32};
    const hybrid={mode:"hybrid",primary:base,fallback:{...base,model:"fallback"},timeoutMs:1000,maxGenerationTokens:32};
    const budget={mode:"budget", candidates:[base],maxCostUsd:0,timeoutMs:1000,maxGenerationTokens:32};
    assert.deepEqual(repo.strategies(),{});
    repo.saveStrategy(hybrid,null);
    repo.saveStrategy(budget,null);
    assert.throws(()=>repo.saveStrategy({...hybrid,maxAttempts:1},null),{status:409});
    assert.throws(()=>repo.saveStrategy({...budget,maxCostUsd:undefined},budget),{status:400});
    assert.throws(()=>repo.saveStrategy({...budget,candidates:[{...base,apiKey:"test-only"}]},budget),{status:400});
    db.close(); db=new DatabaseSync(file);repo=createExperimentRepository(db);
    assert.deepEqual(repo.strategies(),{hybrid,budget});
    assert.deepEqual(repo.get("existing").runs[0].run,historical);
  } finally {db.close();await rm(dir,{recursive:true,force:true});}
});
