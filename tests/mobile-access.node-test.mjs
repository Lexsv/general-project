import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./mobile-fixture.mjs";
import { accessStore } from "../backend/access.mjs";
import { readExecutionResponse } from "../shared/execution-stream-client.ts";

async function setup(t) {
  const f = await fixture();
  t.after(() => f.close());
  const send = (
    path,
    cookie = "",
    body,
    headers = {},
    method = body ? "POST" : "GET",
  ) =>
    fetch(f.origin + "/api/" + path, {
      method,
      headers: {
        cookie,
        origin: f.origin,
        "content-type": "application/json",
        ...headers,
      },
      body: body && JSON.stringify(body),
    });
  async function pair(entry, code) {
    const r = await send("access/" + entry, "", { code });
    assert.equal(r.status, 200);
    const cookie = r.headers.get("set-cookie");
    assert.match(
      cookie,
      entry === "mobile"
        ? /HttpOnly; SameSite=Strict/
        : /HttpOnly; SameSite=Lax/,
    );
    return cookie.split(";")[0];
  }
  const code = f.issue("MOBILE");
  const mobile = await pair("mobile", code);
  const admin = await pair("desktop", f.issue("ADMIN"));
  async function run(path, body) {
    const response = await send(path, mobile, body);
    assert.equal(response.status, 200);
    const raw = await response.clone().text();
    assert.ok(!raw.includes(f.synthetic));
    assert.ok(!raw.includes("memory_proposal"));
    const events = [];
    const result = await readExecutionResponse(response, {
      onEvent: (e) => events.push(e),
    });
    return { result, events };
  }
  return { ...f, send, code, admin, mobile, run };
}
test("One-time role binding, expiration, revocation and secure production cookies", async (t) => {
  const { db, send, mobile, code, issue } = await setup(t);
  const adminCode = issue("ADMIN");
  for (const [entry, token, cookie] of [
    ["mobile", code, ""],
    ["mobile", adminCode, ""],
    ["desktop", adminCode, mobile],
  ])
    assert.equal(
      (await send("access/" + entry, cookie, { code: token })).status,
      403,
    );
  const store = accessStore(db, true);
  assert.match(store.exchange(adminCode, "ADMIN"), /^__Host-gp=.*; Secure$/);
  assert.equal(
    (await send("access", mobile, undefined, { "x-role": "ADMIN" })).status,
    200,
  );
  db.exec("UPDATE client_access SET expires=0");
  assert.equal((await send("mobile", mobile)).status, 401);
});
test("Desktop explicit reveal and ordinary status, deny all privileged requests on mobile", async (t) => {
  const { admin, mobile, send, synthetic, calls } = await setup(t);
  const h = {
    "x-day18-ui": "reveal-provider-key",
    "x-role": "ADMIN",
    "user-agent": "desktop",
  };
  assert.equal((await send("users", admin)).status, 200);
  assert.ok(
    !(await (await send("credentials/openai", admin)).text()).includes(
      synthetic,
    ),
  );
  const reveal = await send("credentials/openai/reveal", admin, {}, h);
  assert.equal(reveal.status, 200);
  assert.ok((await reveal.json()).key === synthetic);
  for (const path of [
    "credentials/openai",
    "credentials/openai/reveal",
    "credentials/openai/request",
    "providers/ollama/request",
    "experiments",
    "experiments/default",
    "mcp-connections",
    "knowledge/documents",
    "knowledge/answer",
    "ai-configuration",
    "users",
    "scheduler",
    "functions",
    "worker-templates",
    "week4/sessions/foo/invariant-turn",
    "week3/sessions",
    "mobile/../credentials/openai?role=ADMIN",
  ])
    for (const method of ["GET", "POST", "PUT", "DELETE"]) {
      const response = await send(
        path,
        mobile,
        method === "GET" ? undefined : {},
        h,
        method,
      );
      assert.equal(response.status, 403, path);
      assert.ok(!(await response.text()).includes(synthetic));
      assert.equal((await send(path, "", undefined, h, method)).status, 401);
    }
  assert.equal(calls.length, 0);
});
test("Mobile chat uses stored credentials, streams sanitized text and restores only mobile history", async (t) => {
  const { admin, mobile, send, synthetic, config, run, calls, db } =
    await setup(t);
  const desktop = await (await send("week3/sessions", admin, {})).json();
  assert.equal((await send("mobile/chats/" + desktop.id, mobile)).status, 403);
  const { id } = await (
    await send("mobile/chats", mobile, { title: "Walk" })
  ).json();
  const path = "mobile/chats/" + id;
  config.echo = true;
  const { result, events } = await run(path, { question: "Say hello" });
  assert.equal(result.status, 200);
  assert.ok(events.some((e) => e.type === "text-delta"));
  assert.ok(calls.length > 0 && calls.every((r) => !r.tools?.length));
  const history = await (await send(path, mobile)).text();
  assert.ok(!history.includes(synthetic));
  assert.deepEqual(
    JSON.parse(history).messages.map((m) => m.role),
    ["user", "assistant"],
  );
  assert.match(history, /redacted/);
  const more = await run(path, { question: "Continue" });
  assert.equal((await more.result.json()).messages.length, 4);
  db.prepare(
    "INSERT INTO week3_history_events SELECT 'desktop-turn',?,max(sequence)+1,'message',? FROM week3_history_events WHERE sessionId=?",
  ).run(
    id,
    JSON.stringify({ role: "assistant", text: "Private desktop answer" }),
    id,
  );
  assert.equal((await send(path, mobile)).status, 403);
  assert.equal(
    (await send(path, mobile, { question: "Continue" })).status,
    403,
  );
});
test("Only approved Playground agents execute. Raw config, provider errors and tool calls stay private", async (t) => {
  const { db, mobile, send, synthetic, config, run, calls } = await setup(t);
  const catalog = await (await send("mobile", mobile)).json();
  assert.deepEqual(catalog, {
    chats: [],
    agents: [{ id: "expert-one", name: "Fitness coach" }],
  });
  const path = "mobile/playground",
    body = { question: "Walk", agentId: "expert-one" };
  for (const extra of [
    { agentId: "unapproved" },
    { provider: "openai" },
    { tools: [] },
    { role: "ADMIN" },
  ])
    assert.equal((await send(path, mobile, { ...body, ...extra })).status, 403);
  assert.equal(calls.length, 0);
  config.echo = true;
  const { result } = await run(path, body);
  assert.equal(result.status, 200);
  assert.match((await result.json()).answer, /redacted/);
  assert.ok(calls.length === 1 && !calls[0].tools);
  config.failure = true;
  assert.equal((await run(path, body)).result.status, 502);
  config.failure = false;
  config.tools = true;
  assert.equal((await run(path, body)).result.status, 502);
  db.exec(
    "UPDATE experiments SET workspace=json_set(workspace,'$.experts[0].rolePrompt','Changed')",
  );
  assert.equal((await send(path, mobile, body)).status, 403);
  assert.ok(!(await (await send("mobile", mobile)).text()).includes(synthetic));
});
test("Manager cannot invoke administrative or MCP operations even on unsolicited calls", async (t) => {
  const { db, mobile, send, config, run, calls } = await setup(t);
  const { id } = await (
    await send("mobile/chats", mobile, { title: "Tools" })
  ).json();
  const path = "mobile/chats/" + id;
  config.tools = true;
  assert.equal(
    (await send(path, mobile, { question: "Tool", execute: true })).status,
    403,
  );
  const { result } = await run(path, { question: "Call a tool" });
  assert.equal(result.status, 502);
  assert.ok(calls.length > 0 && calls.every((r) => !r.tools?.length));
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM week3_history_events WHERE type LIKE 'tool-%'",
      )
      .get().n,
    0,
  );
});
