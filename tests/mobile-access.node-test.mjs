import { run as savedRun } from "../backend/fixtures/experiment.mjs";
import { EventEmitter, once } from "node:events";
import { createExecutionStream } from "../backend/execution-stream.mjs";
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
    assert.deepEqual(await r.json(), {
      role: entry === "mobile" ? "MOBILE" : "ADMIN",
    });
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
  return { ...f, send, pair, code, admin, mobile, run };
}
test("One-time role binding, expiration, revocation and secure production cookies", async (t) => {
  const { db, send, mobile, admin, code, issue } = await setup(t);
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
  for (const [cookie, role] of [
    [mobile, "MOBILE"],
    [admin, "ADMIN"],
    ["", null],
  ]) {
    const r = await send("access", cookie, undefined, { "x-role": "ADMIN" });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { role });
  }
  assert.equal((await send("mobile")).status, 401);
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
test("Mobile chat uses stored credentials, streams sanitized text and restores shared history", async (t) => {
  const { admin, mobile, send, synthetic, config, run, calls, db } =
    await setup(t);
  const desktop = await (await send("week3/sessions", admin, {})).json();
  assert.deepEqual(
    await (await send("mobile/chats/" + desktop.id, mobile)).json(),
    { messages: [] },
  );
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
  assert.equal(
    (await (await send(path, mobile)).json()).messages.at(-1).text,
    "Private desktop answer",
  );
  assert.equal((await run(path, { question: "Continue" })).result.status, 200);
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

async function conversation(t) {
  const f = await setup(t);
  const { send, mobile, admin } = f;
  const { id } = await (
    await send("mobile/chats", mobile, { title: "Shared" })
  ).json();
  const path = "mobile/chats/" + id;
  async function rule() {
    assert.equal(
      (
        await send("week3/sessions/" + id + "/invariants", admin, {
          text: "Never mention Instagram.",
        })
      ).status,
      201,
    );
  }
  return { ...f, id, path, rule };
}

for (const turns of [0, 2])
  test(
    "Blocked desktop message stays outside shared history after " +
      turns +
      " turns",
    async (t) => {
      const { send, run, calls, id, path, rule, admin, mobile, db } =
        await conversation(t);
      for (let i = 0; i < turns; i++)
        assert.equal(
          (await run(path, { question: "Walk" })).result.status,
          200,
        );
      await rule();
      const count = calls.length;
      const question = "Say Instagram. Private desktop marker.";
      const denied = await send(
        "week4/sessions/" + id + "/invariant-turn",
        admin,
        {
          question,
          provider: "openai",
          model: "gpt-5.6-terra",
          turnId: crypto.randomUUID(),
          execute: true,
        },
      );
      assert.equal(denied.status, 422);
      assert.equal(calls.length, count);
      assert.equal(
        db
          .prepare(
            "SELECT count(*) n FROM week3_history_events WHERE json_extract(payload,'$.blocked')=1",
          )
          .get().n,
        1,
      );
      const history = await send(path, mobile);
      assert.ok(!(await history.text()).includes("Private desktop marker"));
      assert.equal(history.status, 200);
      assert.deepEqual((await (await send("mobile", mobile)).json()).chats, [
        { id, title: "Shared" },
      ]);
      assert.equal(
        (await (await send(path, mobile)).json()).messages.length,
        turns * 2,
      );
    },
  );

test("Mobile blocks persist for paired devices across restart without opening desktop tool history", async (t) => {
  const { send, mobile, issue, pair, id, path, rule, db, restart, calls } =
    await conversation(t);
  const second = await pair("mobile", issue("MOBILE"));
  await rule();
  const question = "Say Instagram. Mobile submission.";
  assert.match(
    await (await send(path, mobile, { question })).text(),
    /"type":"failed"/,
  );
  assert.equal(calls.length, 0);
  await restart();
  for (const cookie of [mobile, second]) {
    assert.deepEqual((await (await send(path, cookie)).json()).messages, [
      { role: "user", text: question },
    ]);
  }
  db.prepare(
    "INSERT INTO week3_history_events VALUES(?,?,2,'tool-call','{}')",
  ).run("desktop-tool", id);
  assert.deepEqual(await (await send(path, second)).json(), {
    messages: [{ role: "user", text: question }],
  });
});

test("Legacy blocked messages already behind an advanced cursor have no proven mobile origin", async (t) => {
  const { send, path, id, db, mobile, restart } = await conversation(t);
  db.prepare("INSERT INTO week3_history_events VALUES(?,?,1,'message',?)").run(
    "blocked:legacy",
    id,
    JSON.stringify({ role: "user", text: "private marker", blocked: true }),
  );
  db.prepare("UPDATE mobile_chats SET through_sequence=1 WHERE id=?").run(id);
  await restart();
  assert.deepEqual(await (await send(path, mobile)).json(), { messages: [] });
});

test("Paired clients share desktop turns without granting tools or exposing tool payloads", async (t) => {
  const { admin, mobile, send, issue, pair, calls, run, db, restart } =
    await setup(t);
  const second = await pair("mobile", issue("MOBILE"));
  const { id } = await (await send("week3/sessions", admin, {})).json();
  const path = "mobile/chats/" + id;
  assert.equal((await send(path)).status, 401);
  const desktop = await send(
    "week4/sessions/" + id + "/invariant-turn",
    admin,
    {
      question: "Desktop walk",
      provider: "openai",
      model: "gpt-5.6-terra",
      turnId: crypto.randomUUID(),
      execute: true,
    },
  );
  assert.equal(desktop.status, 200);
  db.prepare(
    "INSERT INTO week3_history_events SELECT ?,?,max(sequence)+1,'tool-result',? FROM week3_history_events WHERE sessionId=?",
  ).run(
    "private-tool",
    id,
    JSON.stringify({ arguments: "hidden-tool-marker" }),
    id,
  );
  await restart();
  for (const cookie of [mobile, second]) {
    assert.deepEqual((await (await send("mobile", cookie)).json()).chats, [
      { id, title: "New session" },
    ]);
    const data = await (await send(path, cookie)).json();
    assert.equal(data.messages[0].text, "Desktop walk");
    assert.ok(
      data.messages.every((m) => Object.keys(m).join() === "role,text"),
    );
    assert.doesNotMatch(JSON.stringify(data), /hidden-tool-marker/);
  }
  const start = calls.length;
  assert.equal(
    (await run(path, { question: "Continue on mobile" })).result.status,
    200,
  );
  assert.ok(calls.slice(start).every((r) => !r.tools?.length));
  assert.doesNotMatch(JSON.stringify(calls.slice(start)), /hidden-tool-marker/);
  assert.match(
    await (await send("week3/sessions/" + id + "/events", admin)).text(),
    /Continue on mobile/,
  );
  const created = await (
    await send("mobile/chats", second, { title: "From phone" })
  ).json();
  assert.ok(
    (await (await send("week3/sessions", admin)).text()).includes(created.id),
  );
});

for (const kind of ["chat", "playground"]) {
  for (const loss of [
    "before",
    "between",
    "expire",
    "cancel",
    "disconnect",
    "idle",
    ...(kind === "chat" ? ["desktop"] : ["edit", "withdraw"]),
  ]) {
    test(
      kind + " streaming authorization: " + loss,
      { timeout: 10000 },
      async (t) => {
        const { send, path, id, mobile, db, config, synthetic } =
          await conversation(t);
        const revoke = () => db.exec("DELETE FROM client_access");
        const ready = Promise.withResolvers(),
          stopped = Promise.withResolvers();
        let provider;
        const emit = (event) =>
          provider.enqueue(
            new TextEncoder().encode("data: " + JSON.stringify(event) + "\n\n"),
          );
        const delta = (delta) =>
          emit({ type: "response.output_text.delta", delta });
        config.stream = (signal) =>
          new Response(
            new ReadableStream({
              start(controller) {
                provider = controller;
                signal.addEventListener("abort", () => stopped.resolve(), {
                  once: true,
                });
                if (loss === "before") {
                  revoke();
                  delta("private answer!");
                  provider.close();
                } else {
                  emit({
                    type: "response.in_progress",
                    usage: { input_tokens: 37, output_tokens: 9 },
                  });
                  delta("authorized prefix! ");
                }
                ready.resolve();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        const r =
          kind === "chat"
            ? await send(path, mobile, { question: "Walk" })
            : await send("mobile/playground", mobile, {
                question: "Walk",
                agentId: "expert-one",
              });
        const reader = r.body.getReader();
        t.after(() => reader.cancel().catch(() => {}));
        await ready.promise;
        let text = "";
        async function read() {
          const { done, value } = await reader.read();
          if (!done) text += new TextDecoder().decode(value);
          return !done;
        }
        if (loss !== "before") {
          while (!text.includes("authorized prefix") && (await read())) {}
          assert.match(text, /authorized prefix/);
          if (loss === "expire") db.exec("UPDATE client_access SET expires=0");
          else if (loss === "withdraw")
            db.exec("UPDATE client_access SET approvals='[]'");
          else if (loss === "edit")
            db.exec(
              "UPDATE experiments SET workspace=json_set(workspace,'$.experts[0].rolePrompt','Changed')",
            );
          else if (loss === "desktop")
            db.prepare(
              "INSERT INTO week3_history_events VALUES(?,?,1,'tool-result','{}')",
            ).run("admin", id);
          else if (loss !== "disconnect") revoke();
        }
        if (loss === "cancel" || loss === "disconnect") await reader.cancel();
        else {
          if (loss !== "idle" && loss !== "before") {
            delta("private answer!");
            emit({
              type: "response.completed",
              response: {
                status: "completed",
                output: [
                  {
                    type: "message",
                    content: [{ type: "output_text", text: "private answer!" }],
                  },
                ],
              },
            });
            provider.close();
          }
          while (await read()) {}
          assert.doesNotMatch(text, /private answer|"type":"completed"/);
          assert.ok(!text.includes(synthetic));
          assert.match(text, /"type":"cancelled"/);
        }
        await stopped.promise;
        if (kind === "chat") {
          if (loss !== "before") {
            const known = db.prepare(
              "SELECT count(*) n FROM week3_history_events WHERE type='metering' AND json_extract(payload,'$.actualInputTokens')=37 AND json_extract(payload,'$.actualOutputTokens')=9",
            );
            for (let i = 0; i < 100 && !known.get().n; i++)
              await new Promise((resolve) => setTimeout(resolve, 10));
            assert.equal(known.get().n, 1);
          }
          assert.equal(
            db
              .prepare(
                "SELECT count(*) n FROM week3_history_events WHERE type='message'",
              )
              .get().n,
            0,
          );
        }
      },
    );
  }
}

test("Backpressure cannot flush queued text or terminal history after authorization loss", async () => {
  const response = new EventEmitter(),
    frames = [];
  let allowed = true;
  const save = (frame) => frames.push(JSON.parse(frame.slice(6)));
  Object.assign(response, {
    writableLength: 0,
    writeHead() {},
    flushHeaders() {},
    write(frame) {
      save(frame);
      return false;
    },
    end: save,
  });
  const stream = createExecutionStream(response, () => allowed);
  const waiting = once(response, "newListener");
  stream.start();
  await waiting;
  void stream.publish({ type: "text-delta", text: "private" });
  const finished = stream.finish(200, { answer: "private" });
  allowed = false;
  response.emit("drain");
  await finished;
  assert.ok(stream.signal.aborted);
  assert.deepEqual(
    frames.map((f) => [f.type, f.sequence]),
    [
      ["started", 1],
      ["cancelled", 2],
    ],
  );
  assert.ok(!JSON.stringify(frames).includes("private"));
});

test("GP-03 paired devices share only matching saved Playground snapshots across workspace profiles", async (t) => {
  const { mobile, admin, pair, issue, send, db, calls } = await setup(t);
  const second = await pair("mobile", issue("MOBILE"));
  const otherAdmin = await pair("desktop", issue("ADMIN"));
  const h = { "x-day18-ui": "experiments" };
  const { workspace } = await (
    await send("experiments/week1-default", admin, undefined, h)
  ).json();
  const expert = workspace.experts[0];
  const saved = "experiments/gp03";
  assert.equal(
    (
      await send(
        "experiments",
        admin,
        { id: "gp03", name: "Saved QA", workspace },
        h,
      )
    ).status,
    201,
  );
  async function save(id, snapshotExpert, resultExpert) {
    const run = savedRun(id);
    run.snapshot.experts = [snapshotExpert];
    run.results[0].expert = resultExpert;
    run.results[0].attempts[0].actualModel = resultExpert.model;
    run.snapshot.question = id + " question";
    run.results[0].attempts[0].text = id + " answer";
    const r = await send(
      saved + "/runs/" + id,
      admin,
      { run, expectedRevision: 0 },
      h,
      "PUT",
    );
    assert.equal(r.status, snapshotExpert === resultExpert ? 200 : 409);
  }
  await save("visible", expert, expert);
  const old = { ...expert, rolePrompt: "Private previous instructions" };
  await save("old", old, old);
  await save("mismatch", expert, old);
  await save("forged", old, expert);
  const url = "mobile/playground?agentId=" + expert.id;
  const history = async (cookie, user) => {
    const response = await send(url + "&user_id=" + user, cookie, undefined, {
      "x-user-id": user,
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  // There are no per-user Playground owners. Client identity hints grant nothing.
  const profiles = [];
  for (const [name, cookie] of [
    ["First QA", admin],
    ["Second QA", otherAdmin],
  ]) {
    const created = await send("users", cookie, { name });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    profiles.push(id);
    const session = await send("week3/sessions", cookie, { profileId: id });
    assert.ok(session.ok);
  }
  assert.notEqual(profiles[0], profiles[1]);
  const first = await history(mobile, profiles[0]);
  assert.deepEqual(first, await history(second, profiles[1]));
  assert.deepEqual(first.configuration, {
    model: expert.model,
    provider: expert.provider,
    maxTokens: expert.maxTokens,
  });
  assert.equal(first.items.length, 1);
  const item = first.items[0];
  assert.deepEqual(item, {
    cursor: item.cursor,
    experiment: "Saved QA",
    question: "visible question",
    answer: "visible answer",
    started: 1,
  });
  assert.doesNotMatch(
    JSON.stringify(first),
    /rolePrompt|reference|evaluation|diagnostic|instructions|old answer|forged|mismatch/i,
  );
  assert.equal(
    (await (await send(saved, otherAdmin, undefined, h)).json()).runs.length,
    2,
  );
  assert.equal((await send(saved, mobile, undefined, h)).status, 403);
  assert.equal(
    (
      await send(
        "mobile/playground?agentId=unapproved&user_id=system-one",
        second,
      )
    ).status,
    403,
  );
  assert.equal((await send(url + "&before=0", mobile)).status, 400);
  assert.equal((await send(url)).status, 401);
  assert.equal(calls.length, 0);
  for (const cookie of [mobile, second]) {
    const r = await send("mobile/playground", cookie, {
      agentId: expert.id,
      question: item.question,
    });
    assert.equal((await readExecutionResponse(r)).status, 200);
  }
  assert.equal(calls.length, 2);
  assert.ok(
    calls.every((c) => !JSON.stringify(c).includes("Synthetic reference")),
  );
  for (let i = 0; i < 10; i++) await save("page" + i, expert, expert);
  const latest = await history(mobile, profiles[1]);
  assert.equal(latest.items.length, 10);
  assert.equal(latest.items[0].question, "page9 question");
  const older = await (
    await send(url + "&before=" + latest.next, second)
  ).json();
  assert.deepEqual(older.items, [item]);
  assert.equal(older.next, null);
  const restricted = await pair(
    "mobile",
    accessStore(db, false).issue("MOBILE"),
  );
  assert.equal((await send(url, restricted)).status, 403);
  assert.deepEqual(
    (await (await send("mobile", restricted)).json()).agents,
    [],
  );
  db.exec(
    "UPDATE experiments SET workspace=json_set(workspace,'$.experts[0].rolePrompt','Changed') WHERE id='week1-default'",
  );
  assert.equal((await send(url, second)).status, 403);
  assert.equal(
    (
      await send("mobile/playground", second, {
        agentId: expert.id,
        question: "Test",
      })
    ).status,
    403,
  );
  assert.equal(calls.length, 2);
});
