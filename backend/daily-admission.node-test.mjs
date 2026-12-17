import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { createSessionServer } from "../tests/admin-server.mjs";
import { createDailyAdmission } from "./daily-admission.mjs";
import { createSavedProviderTransport } from "./credentials.mjs";

const body = { model: "gpt-4o-mini", input: "answer", max_output_tokens: 64 };
const receipt = { model: body.model, usage: { input_tokens: 10, output_tokens: 5 } };
const deny = (code) => (e) => e.reply?.body.limitCode === code;
const store = { status: async () => true, read: async () => "synthetic" };
function fixture(t, options = { dailyUsd: 1 }) {
  const dir = mkdtempSync(join(tmpdir(), "day34-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "test.sqlite");
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  const policy = createDailyAdmission(db, options);
  return { db, policy, path };
}

test("profile quota deduplicates retries and hits, isolates profiles and rolls at UTC midnight", (t) => {
  let at = Date.parse("2026-12-17T23:59:59Z");
  const { policy, db } = fixture(t, { requests: 2, now: () => at });
  const task = (profile, id) => policy.within(profile, id, () => policy.cached());
  task("a", "1");
  task("a", "1");
  task("a", "2");
  assert.throws(() => task("a", "3"), deny("daily_requests"));
  task("b", "3");
  at += 1000;
  task("a", "3");
  assert.equal(db.prepare("SELECT count(*) n FROM daily_requests").get().n, 4);
});

test("atomic holds across SQLite connections, restart, late receipt and original day ownership", (t) => {
  let at = Date.parse("2026-12-17T23:59:59Z");
  const options = { dailyUsd: 0.00012, now: () => at };
  const { policy, db, path } = fixture(t, options);
  const ticket = policy.reserve("openai", body);
  ticket.release();
  const db2 = new DatabaseSync(path);
  t.after(() => db2.close());
  const other = createDailyAdmission(db2, options);
  assert.equal(ticket.settle({ usage: { input_tokens: 1 } }), false);
  assert.throws(() => other.reserve("openai", body), deny("daily_budget"));
  assert.equal(db.prepare("SELECT count(*) n FROM daily_requests").get().n, 1);
  at += 1000;
  const next = other.reserve("openai", body);
  assert.equal(ticket.settle(receipt), true);
  assert.equal(ticket.settle(receipt), false);
  assert.throws(() => other.reserve("openai", body), deny("daily_budget"));
  assert.deepEqual(
    db
      .prepare("SELECT day,basis,charged FROM daily_attempts ORDER BY day")
      .all()
      .map((r) => Object.values(r)),
    [
      ["2026-12-17", "estimated", 4500],
      ["2026-12-18", "held", null],
    ],
  );
  next.release();
});

test("receipt above estimate stops further paid work and local calls remain available", (t) => {
  const { policy } = fixture(t, { dailyUsd: 0.001 });
  const ticket = policy.reserve("openai", body);
  ticket.release();
  ticket.settle({ usage: { input_tokens: 1, output_tokens: 10000 } });
  assert.throws(() => policy.reserve("openai", body), deny("daily_budget"));
  const local = policy.reserve("ollama", { model: "local" }, true);
  local.settle();
  local.release();
});

test("unsupported, unbounded and unpriced work fails before network or quota consumption", async (t) => {
  const { policy, db } = fixture(t, { dailyUsd: 1, requests: 1 });
  let calls = 0;
  const transport = createSavedProviderTransport(
    store,
    async () => {
      calls++;
    },
    undefined,
    undefined,
    undefined,
    policy,
  );
  for (const request of [
    { ...body, model: "unknown" },
    { ...body, max_output_tokens: undefined },
    { ...body, parameters: { service_tier: "priority" } },
    { ...body, tools: [{ type: "web_search" }] },
  ])
    assert.equal((await transport("openai", request)).body.limitCode, "unpriced");
  assert.equal(calls, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM daily_requests").get().n, 0);
});

test("concurrent saved requests cannot spend the same balance or release unknown exposure", async (t) => {
  const { policy, db } = fixture(t, { dailyUsd: 0.00014 });
  let calls = 0;
  const transport = createSavedProviderTransport(
    store,
    async () => {
      calls++;
      await new Promise((resolve) => setImmediate(resolve));
      throw Error("timeout");
    },
    undefined,
    undefined,
    undefined,
    policy,
  );
  const results = await Promise.all(Array.from({ length: 4 }, () => transport("openai", body)));
  assert.equal(calls, 1);
  assert.equal(results.filter((r) => r.body.limitCode === "daily_budget").length, 3);
  assert.equal(db.prepare("SELECT basis FROM daily_attempts").get().basis, "held");
});

test("pre-dispatch cancellation costs nothing, busy is terminal and slots recover", async (t) => {
  const { policy, db } = fixture(t, { dailyUsd: 1, requests: 2, concurrency: 1 });
  const transport = createSavedProviderTransport(
    store,
    async () => Response.json(receipt),
    undefined,
    undefined,
    undefined,
    policy,
  );
  await transport("openai", body, undefined, AbortSignal.abort());
  const busy = policy.reserve("openai", body);
  assert.equal((await transport("openai", body)).body.limitCode, "busy");
  busy.release();
  busy.release();
  assert.equal((await transport("openai", body)).status, 200);
  assert.equal((await transport("openai", body)).body.limitCode, "daily_requests");
  assert.equal(db.prepare("SELECT count(*) n FROM daily_attempts").get().n, 2);
});

test("native HTTP General allowance survives restart and returns a distinct terminal reset message", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "day34-api-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  for (const status of [200, 403]) {
    const server = createSessionServer(join(dir, "app.sqlite"), {
      dataDir: dir,
      credentialStore: store,
      fetcher: async () => {
        calls++;
        return Response.json(receipt);
      },
      admission: { requests: 1, dailyUsd: 1 },
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const url = "http://127.0.0.1:" + server.address().port;
      const clock = await fetch(url + "/api/sessions/context/server-time");
      assert.equal((await clock.json()).serverOnly, true);
      const response = await fetch(url + "/api/credentials/openai/request", {
        method: "POST",
        headers: { origin: url, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, status);
      if (status === 403) {
        const data = await response.json();
        assert.equal(data.limitCode, "daily_requests");
        assert.match(data.resetAt, /T00:00:00.000Z$/);
        assert.match(data.error, /profile request limit/);
      }
    } finally {
      server.close();
      await once(server, "close");
    }
  }
  assert.equal(calls, 1);
});

test("nested retrieval guard preserves approval transaction and rollback boundaries", (t) => {
  const { db, policy } = fixture(t, { requests: 1 });
  db.exec("BEGIN IMMEDIATE");
  const ticket = policy.reserve("openai", body);
  assert.throws(() => policy.reserve("openai", body), deny("daily_requests"));
  assert.equal(db.isTransaction, true);
  db.exec("COMMIT");
  ticket.settle(receipt);
  ticket.release();
  assert.equal(db.prepare("SELECT count(*) n FROM daily_attempts").get().n, 1);
});

test("actual local adapter charges one profile slot per task across calls, never a marginal API fee", async (t) => {
  const { db, policy } = fixture(t, { requests: 1, dailyUsd: 0 });
  const { createOllamaProvider } = await import("./ollama-provider.mjs");
  let calls = 0;
  const model = "fixture:small";
  const ollama = createOllamaProvider({
    baseUrl: "http://localhost:11434",
    admission: policy,
    fetcher: async (url) => {
      if (url.endsWith("/api/show"))
        return Response.json({
          capabilities: ["completion"],
          model_info: { "general.architecture": "fixture", "fixture.context_length": 32768 },
        });
      calls++;
      return Response.json({
        model,
        done: true,
        message: { role: "assistant", content: "fixture" },
      });
    },
  });
  const ask = () =>
    ollama.request({
      model,
      messages: [{ role: "user", content: "test" }],
      stream: false,
      options: { num_predict: 32 },
    });
  await policy.within("profile-a", "turn", async () => {
    assert.equal((await ask()).status, 200);
    assert.equal((await ask()).status, 200);
  });
  assert.equal((await policy.within("profile-a", "next", ask)).body.limitCode, "daily_requests");
  assert.equal(calls, 2);
  assert.equal(db.prepare("SELECT sum(charged) n FROM daily_attempts").get().n, 0);
});

test("two slots refuse excess work immediately and make progress after settlement", async (t) => {
  const { policy } = fixture(t, { dailyUsd: 1, concurrency: 2 });
  let peak = 0,
    active = 0;
  const transport = createSavedProviderTransport(
    store,
    async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      return Response.json(receipt);
    },
    undefined,
    undefined,
    undefined,
    policy,
  );
  const replies = await Promise.all(Array.from({ length: 4 }, () => transport("openai", body)));
  assert.equal(peak, 2);
  assert.equal(replies.filter((r) => r.body.limitCode === "busy").length, 2);
  assert.equal((await transport("openai", body)).status, 200);
});

test("failed SQLite admission rolls back the request and never sends", async (t) => {
  const { policy, db } = fixture(t);
  db.exec(
    "CREATE TRIGGER reject_attempt BEFORE INSERT ON daily_attempts BEGIN SELECT RAISE(ABORT,'write failed'); END",
  );
  let calls = 0;
  const transport = createSavedProviderTransport(
    store,
    async () => {
      calls++;
    },
    undefined,
    undefined,
    undefined,
    policy,
  );
  assert.equal((await transport("openai", body)).status, 503);
  assert.equal(db.prepare("SELECT count(*) n FROM daily_requests").get().n, 0);
  assert.equal(calls, 0);
});

test("Console verification accounts for a one-token chat probe and settles its reported price once", async (t) => {
  const { policy, db } = fixture(t, { dailyUsd: 1, requests: 1 });
  const { createCredentialRoutes } = await import("./credentials.mjs");
  const { Readable } = await import("node:stream");
  let calls = 0;
  const route = createCredentialRoutes(
    store,
    async (_url, init) => {
      calls++;
      assert.equal(JSON.parse(init.body).max_tokens, 1);
      return Response.json({ usage: { cost: 0.0001 } });
    },
    policy,
  );
  const request = async (revision) => {
    const req = Readable.from([
      JSON.stringify({ clientId: "fixture", revision, model: "deepseek-v4-pro" }),
    ]);
    req.method = revision ? "POST" : "GET";
    req.headers = {
      host: "localhost",
      origin: "http://localhost",
      "content-type": "application/json",
    };
    let result;
    await route(
      req,
      "/api/credentials/opencode-console" + (revision ? "/verify" : ""),
      (status, data) => {
        result = { status, data };
      },
    );
    return result;
  };
  const verified = await request(1);
  assert.equal(verified.data.verification, "verified", JSON.stringify(verified));
  assert.equal(
    db.prepare("SELECT charged FROM daily_attempts WHERE basis='reported'").get().charged,
    100000,
  );
  assert.equal((await request(2)).data.limitCode, "daily_requests");
  assert.equal((await request()).data.verification, "unchecked");
  assert.equal(calls, 1);
});

test("embedding catalog probes stay bounded independently of profile quota", async (t) => {
  const { policy, db } = fixture(t, { requests: 1, dailyUsd: 0 });
  const { createOllamaProvider } = await import("./ollama-provider.mjs");
  const ollama = createOllamaProvider({
    baseUrl: "http://localhost:11434",
    admission: policy,
    fetcher: async (url, init) => {
      if (url.endsWith("/api/tags"))
        return Response.json({ models: [{ name: "a" }, { name: "b" }] });
      if (url.endsWith("/api/show"))
        return Response.json({
          capabilities: ["embedding"],
          model_info: { "general.architecture": "fixture" },
        });
      return Response.json({
        model: JSON.parse(init.body).model,
        embeddings: [Array(768).fill(0.1)],
      });
    },
  });
  const models = await policy.within("general", "catalog", () => ollama.discover());
  assert.deepEqual(
    models.map((m) => m.embeddingDimensions),
    [768, 768],
  );
  assert.equal(db.prepare("SELECT count(*) n FROM daily_requests").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM daily_attempts").get().n, 2);
});
