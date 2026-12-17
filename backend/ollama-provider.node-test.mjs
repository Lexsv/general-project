import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionServer } from "../tests/admin-server.mjs";
import { createOllamaProvider, ollamaBaseUrl } from "./ollama-provider.mjs";
import { createSavedProviderTransport } from "./credentials.mjs";
import { createProviderRegistry } from "../shared/provider-registry.ts";
import { createServerManagerLlmAdapter } from "./manager-llm-adapter.ts";
import {
  ollamaModel,
  publicOllamaModels,
  ollamaOptions,
  ollamaUsage,
  ollamaTiming,
} from "../shared/ollama-protocol.ts";
import { finishMeter } from "../shared/token-meter.ts";
import { aiAssignmentProblem } from "../shared/ai-configuration-capabilities.ts";
import { configuredEmbedding, createEmbeddingProvider } from "./knowledge-embeddings.mjs";
const metadata = {
  capabilities: ["completion", "tools", "thinking"],
  thinking: { values: [true, false], default: false },
  model_info: {
    "general.architecture": "fixture",
    "fixture.context_length": 32768,
  },
};
const result = {
  model: "fixture:small",
  done: true,
  message: { role: "assistant", content: "Synthetic answer" },
  prompt_eval_count: 40,
  eval_count: 10,
  total_duration: 4000000000,
  load_duration: 1000000000,
  prompt_eval_duration: 1000000000,
  eval_duration: 2000000000,
};
const request = {
  model: "fixture:small",
  stream: false,
  messages: [{ role: "user", content: "Synthetic question" }],
  options: { num_predict: 256 },
};

test("native streaming and structured calls suppress supported thinking by default", async () => {
  const f = fixture(body => body.stream
    ? new Response([
        {model:request.model, message:{role:"assistant",thinking:"Private reasoning"}, done:false},
        {...result, message:{role:"assistant",content:"Hello"}},
      ].map(frame=>JSON.stringify(frame)+"\n").join(""),{headers:{"content-type":"application/x-ndjson"}})
    : Response.json(result), {...metadata,thinking:{values:[true,false],default:true}});
  const text=[];
  const response = await f.service.request(request,undefined,undefined,undefined,undefined,{
    text:true,onEvent(event){if(event.type==="text-delta")text.push(event.text);},
  });
  assert.equal(response.status,200);
  assert.equal(f.calls.at(-1).body.stream,true);
  assert.equal(f.calls.at(-1).body.think,false);
  assert.deepEqual(text,["Hello"]);
  assert.deepEqual(ollamaUsage(response.body),{input:40,output:10});
  await f.service.request({...request,format:{type:"object"}});
  assert.equal(f.calls.at(-1).body.think,false);
  await f.service.request({...request,think:true},undefined,undefined,undefined,undefined,{text:false});
  assert.equal(f.calls.at(-1).body.think,true);
  await f.service.request(request);
  assert.equal(f.calls.at(-1).body.think,undefined);
});

function fixture(chat = () => Response.json(result), show = metadata, digest = () => "fixture-digest") {
  const calls = [];
  const fetcher = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ url, body, options });
    if (url.endsWith("/api/tags"))
      return Response.json({ models: [{ name: "fixture:small", digest: digest() }] });
    if (url.endsWith("/api/show")) return Response.json(show);
    return chat(body, options);
  };
  return {
    calls,
    fetcher,
    service: createOllamaProvider({
      baseUrl: "http://localhost:11434",
      fetcher,
    }),
  };
}

test("embedding assignment offers verified output dimensions and excludes remote and chat-only models", async () => {
  const id = request.model;
  const embeddingMetadata = { capabilities: ["embedding"], model_info: { ...metadata.model_info, "fixture.embedding_length": 512 } };
  const modes = [[embeddingMetadata, true], [{ ...embeddingMetadata, model_info: metadata.model_info }, true], [{ ...embeddingMetadata, remote_model: "remote" }, false], [metadata, false]];
  for (const [show, supported] of modes) {
    const denied = () => assert.fail("Cloud access is forbidden");
    const f = fixture(body => {
      assert(supported, "Do not probe remote or chat-only models");
      assert.equal(body.model, id);
      assert.equal(body.truncate, false);
      assert.equal(body.input.length, 1);
      return Response.json({ model: id, embeddings: [Array(768).fill(0.1)] });
    }, show);
    const registry = createProviderRegistry(undefined, {}, { ollamaDiscover: f.service.discover });
    await registry.get("ollama").discover();
    const assignment = { providerId: "ollama", modelId: id };
    assert.deepEqual(registry.get("ollama").embeddingCatalog(), supported ? [id] : []);
    assert.equal(!aiAssignmentProblem(registry, "embeddings", assignment), supported);
    const provider = createEmbeddingProvider({ discoverOpenAI: denied, embedOpenAI: denied }, f.service);
    if (supported) assert.equal((await configuredEmbedding(assignment, f.service)).dimensions, 768);
    else await assert.rejects(configuredEmbedding(assignment, f.service), /assigned embedding model is unavailable/);
    assert.equal((await provider.discover(true, "ollama")).length, supported ? 1 : 0);
    assert.equal(f.calls.filter(({ url }) => url.endsWith("/api/embed")).length, supported ? 1 : 0);
    if (show === embeddingMetadata) {
      const [model] = await f.service.discover();
      assert.equal(model.declaredEmbeddingDimensions, 512);
      assert.equal(model.embeddingDimensions, 768);
      const { embeddingDimensionSource: _source, ...cached } = model;
      assert.equal(publicOllamaModels([cached])[0].embeddingDimensions, undefined);
    }
  }
});

test("an invalid Ollama probe is rejected and retried, and a new digest invalidates the verified dimensions", async () => {
  const id = request.model;
  let revision = "old", model = "wrong:tag", vectors = [[1, 2, 3]];
  const f = fixture(() => Response.json({ model, embeddings: vectors }), { ...metadata, capabilities: ["embedding"] }, () => revision);
  const assignment = { providerId: "ollama", modelId: id };
  assert.equal((await f.service.discover())[0].embeddingDimensions, undefined);
  model = id;
  vectors = [[0, 0, 0]];
  await assert.rejects(configuredEmbedding(assignment, f.service), /probe returned an invalid model or vector/);
  vectors = [[1, 2, 3]];
  const profile = await configuredEmbedding(assignment, f.service);
  assert.equal(profile.dimensions, 3);
  const provider = createEmbeddingProvider({}, f.service);
  assert.equal((await provider.verify(profile)).dimensions, 3);
  vectors = [[1, 2]];
  await assert.rejects(provider.embedOne(profile, "changed result"), /vector dimensions/);
  revision = "new";
  assert.equal((await configuredEmbedding(assignment, f.service)).dimensions, 2);
  const before = f.calls.filter(({url}) => url.endsWith("/api/embed")).length;
  await assert.rejects(provider.embedOne(profile, "old profile"), /recorded embedding dimensions/);
  assert.equal(f.calls.filter(({url}) => url.endsWith("/api/embed")).length, before);
});
test("native discovery, model capabilities, selected options and timing; no credential access", async () => {
  const f = fixture();
  const models = await f.service.discover();
  assert.equal(models[0].id, request.model);
  const forbidden = () => {
    throw Error("Credential access forbidden");
  };
  const transport = createSavedProviderTransport(
    { status: forbidden, read: forbidden },
    forbidden,
    undefined,
    undefined,
    f.service,
  );
  const reply = await transport("ollama", {
    ...request,
    think: false,
    options: {
      num_predict: 256,
      temperature: 0,
      top_p: 0.9,
      top_k: 20,
      num_ctx: 4096,
      seed: 7,
    },
  });
  assert.equal(reply.status, 200);
  assert.equal(f.calls.at(-1).url, "http://localhost:11434/api/chat");
  assert.deepEqual(f.calls.at(-1).body.options, {
    num_predict: 256,
    temperature: 0,
    top_p: 0.9,
    top_k: 20,
    num_ctx: 4096,
    seed: 7,
  });
  assert.equal(f.calls.at(-1).body.think, false);
  assert.equal(f.calls.at(-1).options.headers.Authorization, undefined);
  assert.deepEqual(ollamaUsage(reply.body), { input: 40, output: 10 });
  assert.deepEqual(ollamaTiming(reply.body), {
    totalMs: 4000,
    loadMs: 1000,
    promptMs: 1000,
    generationMs: 2000,
    tokensPerSecond: 5,
    promptTokensPerSecond: 40,
  });
  const meter = finishMeter(
    { provider: "ollama", model: request.model },
    reply.body,
    "/api/providers/ollama/request",
  );
  assert.equal(meter.actualTotalTokens, 50);
  assert.equal(
    finishMeter(
      { provider: "ollama", model: request.model },
      { ...result, usage: { total_tokens: 999 } },
      "/api/providers/ollama/request",
    ).actualTotalTokens,
    50,
  );
  assert.equal(meter.estimatedRequestCost, undefined);
});
for (const [name, chat, status] of [
  [
    "missing model",
    () => Response.json({ error: "raw secret" }, { status: 404 }),
    404,
  ],
  [
    "API error",
    () => Response.json({ error: "raw secret" }, { status: 500 }),
    502,
  ],
  [
    "connection error",
    () => {
      throw Error("raw secret");
    },
    503,
  ],
  [
    "timeout",
    () => {
      throw new DOMException("raw secret", "TimeoutError");
    },
    504,
  ],
  [
    "model substitution",
    () => Response.json({ ...result, model: "different" }),
    422,
  ],
])
  test(name + " has no fallback and does not expose raw errors", async () => {
    const f = fixture(chat);
    const reply = await f.service.request(request);
    assert.equal(reply.status, status);
    assert.ok(!JSON.stringify(reply).includes("raw secret"));
    assert.equal(f.calls.filter((c) => c.url.endsWith("/api/chat")).length, 1);
    assert.ok(
      f.calls.every((c) => c.url.startsWith("http://localhost:11434/api/")),
    );
  });
test("unavailable, cloud, unsupported tools, invalid options and cancelled requests never generate", async () => {
  for (const [show, value] of [
    [{ ...metadata, remote_host: "https://ollama.com" }, request],
    [
      { ...metadata, capabilities: ["completion"] },
      { ...request, tools: [{}] },
    ],
    [
      metadata,
      { ...request, options: { num_predict: 256, reasoning_effort: "high" } },
    ],
    [
      { ...metadata, thinking: { values: [true] } },
      { ...request, think: false },
    ],
  ]) {
    const f = fixture(undefined, show);
    assert.equal((await f.service.request(value)).status, 422);
    assert.ok(!f.calls.some((c) => c.url.endsWith("/api/chat")));
  }
  const f = fixture();
  assert.equal((await f.service.request(request, () => false)).status, 409);
  assert.equal(f.calls.length, 1);
  for (const base of [
    "https://ollama.com",
    "http://user:pass@localhost:11434",
    "http://localhost:11434/api/chat",
  ])
    assert.throws(() => ollamaBaseUrl(base));
});
test("native manager preserves history, tools, schema, auxiliary selection and content-free accounting", async () => {
  const f = fixture();
  const registry = createProviderRegistry(
    undefined,
    {},
    { ollamaDiscover: f.service.discover },
  );
  await registry.get("ollama").discover();
  const transport = createSavedProviderTransport(
    {},
    f.fetcher,
    undefined,
    undefined,
    f.service,
  );
  const adapter = createServerManagerLlmAdapter(
    { providerId: "ollama", model: request.model },
    registry,
    transport,
  );
  const meters = [];
  const messages = [
    { role: "system", content: "System" },
    { role: "user", content: "First" },
    { role: "assistant", content: "Answer" },
    { role: "user", content: "Follow-up" },
  ];
  assert.deepEqual(
    await adapter.complete({
      messages,
      tools: [],
      onMeter: async (m) => meters.push(m),
    }),
    { text: "Synthetic answer" },
  );
  assert.deepEqual(f.calls.at(-1).body.messages.slice(-3), messages.slice(-3));
  assert.equal(meters.at(-1).actualTotalTokens, 50);
  assert.equal(meters.at(-1).timing.tokensPerSecond, 5);
  await adapter.context.summarize("Synthetic history");
  assert.ok(
    f.calls
      .filter((c) => c.url.endsWith("/api/chat"))
      .every((c) => c.body.model === request.model),
  );
  assert.ok(!JSON.stringify(meters).includes("Synthetic answer"));
});
test("unknown usage and timing stay unknown; true zero counts remain zero", () => {
  assert.deepEqual(ollamaUsage({}), { input: undefined, output: undefined });
  assert.deepEqual(ollamaUsage({ prompt_eval_count: 0, eval_count: 0 }), {
    input: 0,
    output: 0,
  });
  assert.equal(
    ollamaTiming({ eval_count: 0, eval_duration: 0 }).tokensPerSecond,
    undefined,
  );
});
test("native error retains only reported usage, never raw error content", async () => {
  const f = fixture(() =>
    Response.json(
      {
        error: "sensitive provider details",
        prompt_eval_count: 40,
        eval_count: 10,
      },
      { status: 500 },
    ),
  );
  const reply = await f.service.request(request);
  assert.equal(reply.status, 502);
  assert.deepEqual(reply.body, {
    error: "Ollama request failed (HTTP 500).",
    upstreamStatus: 500,
    prompt_eval_count: 40,
    eval_count: 10,
  });
  const meter = finishMeter(
    { provider: "ollama", model: request.model },
    reply.body,
    "/api/providers/ollama/request",
  );
  assert.equal(meter.actualTotalTokens, 50);
});
test("HTTP proxy enforces local UI access and preserves timing meters across restart", async (t) => {
  const { createSessionServer } = await import("../tests/admin-server.mjs");
  const { once } = await import("node:events");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "d26-native-"));
  const f = fixture();
  let server, base;
  const start = async () => {
    server = createSessionServer(join(dir, "test.sqlite"), {
      ollamaBaseUrl: "http://localhost:11434",
      ollamaFetch: async (url, options) =>
        url.endsWith("/api/show") &&
        JSON.parse(options.body).model === "embed-only:small"
          ? Response.json({ ...metadata, capabilities: ["embedding"] })
          : f.fetcher(url, options),
      credentialStore: { status: async () => false },
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = "http://127.0.0.1:" + server.address().port;
  };
  const stop = async () => {
    const done = once(server, "close");
    server.close();
    server.closeAllConnections();
    await done;
  };
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  await start();
  const api = async (path, method = "GET", body) =>
    fetch(base + path, {
      method,
      headers: {
        Origin: base,
        "Content-Type": "application/json",
        "X-Day18-UI": "ollama",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  assert.equal(
    (await fetch(base + "/api/providers/ollama/models")).status,
    403,
  );
  assert.equal(
    (
      await fetch(base + "/api/providers/ollama/models", {
        headers: { "X-Day18-UI": "ollama", Origin: "http://evil.example" },
      })
    ).status,
    403,
  );
  assert.equal((await api("/api/providers/ollama/models")).status, 200);
  assert.equal(
    (await api("/api/providers/ollama/request", "POST", request)).status,
    200,
  );
  const beforeChat = f.calls.filter((c) => c.url.endsWith("/api/chat")).length;
  const blocked = await api("/api/providers/ollama/request", "POST", {
    ...request,
    model: "embed-only:small",
  });
  assert.equal(blocked.status, 422);
  assert.match((await blocked.json()).error, /conversational/);
  assert.equal(
    f.calls.filter((c) => c.url.endsWith("/api/chat")).length,
    beforeChat,
  );
  assert.equal(
    (
      await api("/api/providers/ollama/embed", "POST", {
        model: "embed-only:small",
        input: "Synthetic",
      })
    ).status,
    404,
  );

  assert.equal(
    (await api("/api/providers/ollama/pull", "POST", { model: request.model }))
      .status,
    404,
  );
  assert.equal(
    (
      await api("/api/credentials/ollama/verify", "POST", {
        model: request.model,
      })
    ).status,
    404,
  );
  const session = await (await api("/api/week3/sessions", "POST", {})).json();
  const run = {
    id: "fixture-run-event",
    sessionId: session.id,
    type: "run",
    payload: {
      id: "fixture-turn",
      conversationId: session.id,
      agentId: "manager",
      status: "completed",
      startedAt: 1,
      messageIds: [],
      toolExecutionIds: [],
    },
  };
  assert.equal(
    (await api("/api/week3/sessions/" + session.id + "/events", "POST", run)).status,
    201,
  );
  const meter = {
    ...finishMeter(
      {
        id: "fixture-meter",
        provider: "ollama",
        model: request.model,
        library: "js-tiktoken",
        startedAt: 1,
        status: "running",
      },
      result,
      "/api/providers/ollama/request",
    ),
    sessionId: session.id,
    runId: "fixture-turn",
  };
  const event = {
    id: "fixture-event",
    sessionId: session.id,
    type: "metering",
    payload: meter,
  };
  const written = await api(
    "/api/week3/sessions/" + session.id + "/events",
    "POST",
    event,
  );
  assert.equal(meter.timing.promptTokensPerSecond, 40);
  assert.equal(written.status, 201, await written.text());
  await stop();
  await start();
  const events = await (
    await api("/api/week3/sessions/" + session.id + "/events")
  ).json();
  assert.equal(
    events.find((e) => e.type === "metering").payload.actualTotalTokens,
    50,
  );
  assert.equal(
    events.find((e) => e.type === "metering").payload.timing.tokensPerSecond,
    5,
  );
  assert.equal(events.find(e=>e.type==='metering').payload.timing.promptTokensPerSecond,40);
});
test("invalid native configuration cannot disable independently configured providers", async () => {
  const fetcher = () => {
    throw Error("No native network access permitted");
  };
  const local = createOllamaProvider({ baseUrl: "not a URL", fetcher });
  assert.equal((await local.request(request)).status, 422);
  const cloudFetch = async () =>
    Response.json({
      model: "selected",
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: "Synthetic" }],
        },
      ],
    });
  const transport = createSavedProviderTransport(
    { status: async () => true, read: async () => "synthetic" },
    cloudFetch,
    undefined,
    undefined,
    local,
  );
  assert.equal(
    (
      await transport("openai", {
        model: "selected",
        input: [{ role: "user", content: "Synthetic" }],
      })
    ).status,
    200,
  );
});
test("native auxiliary schemas retain the selected model and tool call identities never collide", async () => {
  const { createServerInstructionDetector } =
    await import("./instruction-detector-config.ts");
  const { conversationalAdapter } = await import("./knowledge-rag.mjs");
  const { verifyProposalFormat, strictProposalFormat } =
    await import("./memory-proposal-provider.ts");
  const f = fixture((body) =>
    Response.json({
      ...result,
      message: {
        content: JSON.stringify(
          body.format?.properties?.operations
            ? { operations: [] }
            : body.format?.properties?.version
              ? { version: 1, facts: [], topic: { kind: "dialogue" } }
              : { ok: true },
        ),
      },
    }),
  );
  const registry = createProviderRegistry(
    undefined,
    {},
    { ollamaDiscover: f.service.discover },
  );
  await registry.get("ollama").discover();
  const transport = createSavedProviderTransport(
    {},
    f.fetcher,
    undefined,
    undefined,
    f.service,
  );
  const detector = createServerInstructionDetector(
    { providerId: "ollama", model: request.model },
    registry,
    async () => {},
    transport,
  );
  assert.deepEqual(
    await detector.detect({ userMessage: "Explain the system.", habits: "" }),
    { ok: true, operations: [] },
  );
  assert.equal(f.calls.at(-1).body.options.num_predict, 512);
  assert.equal(
    await verifyProposalFormat("ollama", request.model, transport),
    true,
  );
  assert.ok(strictProposalFormat("ollama").format);
  const factory = conversationalAdapter(
    registry,
    transport,
    async () => {},
    {},
  );
  const adapter = await factory("ollama", request.model, undefined, {
    analysis: true,
    schema: { type: "object", properties: { ok: { type: "boolean" } } },
  });
  await adapter.complete({
    messages: [{ role: "user", content: "Synthetic analysis" }],
    tools: [],
  });
  assert.deepEqual(f.calls.at(-1).body.format, {
    type: "object",
    properties: { ok: { type: "boolean" } },
  });
  assert.ok(
    f.calls
      .filter((c) => c.url.endsWith("/api/chat"))
      .every(
        (c) =>
          c.body.model === request.model &&
          !("response_format" in c.body) &&
          !("max_completion_tokens" in c.body),
      ),
  );
  const toolsAdapter = createServerManagerLlmAdapter(
    { providerId: "ollama", model: request.model },
    registry,
    async () => ({
      status: 200,
      body: {
        ...result,
        message: {
          content: "",
          tool_calls: [
            { function: { name: "calculate", arguments: { x: 1 } } },
          ],
        },
      },
    }),
  );
  const a = await toolsAdapter.complete({ messages: [], tools: [] }),
    b = await toolsAdapter.complete({ messages: [], tools: [] });
  assert.equal(a.toolCalls[0].toolId, "calculate");
  assert.deepEqual(a.toolCalls[0].arguments, { x: 1 });
  assert.notEqual(a.toolCalls[0].id, b.toolCalls[0].id);
});

test("an empty origin never dispatches to a default Ollama server", async () => {
  let calls = 0;
  const provider = createOllamaProvider({ baseUrl: "", fetcher: () => calls++ });
  await assert.rejects(provider.discover(), /unconfigured/);
  assert.equal((await provider.request(request)).status, 422);
  assert.equal(calls, 0);
});

test("URL-only save switches native HTTP discovery and chat, survives restart and respects revocation", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "ollama-url-"));
  const db = join(folder, "sessions.sqlite");
  const calls = [];
  const upstream = createServer((req, res) => {
    calls.push(req.url);
    req.resume();
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({
      "/api/tags": {models: [{name: request.model}]},
      "/api/show": metadata,
      "/api/chat": result,
    }[req.url]));
  });
  let app;
  t.after(async () => {
    await app?.[Symbol.asyncDispose]();
    await upstream[Symbol.asyncDispose]();
    rmSync(folder, {recursive:true, force:true});
  });
  async function listen(server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return "http://127.0.0.1:" + server.address().port;
  }
  const origin = await listen(upstream);
  async function start(baseUrl, allowedOrigins) {
    await app?.[Symbol.asyncDispose]();
    app = createSessionServer(db, {
      dataDir: folder, ollamaBaseUrl: baseUrl, ollamaAllowedOrigins: allowedOrigins,
    });
    const host = await listen(app);
    return async (path, method = "GET", body) => {
      const res = await fetch(host + "/api/providers/ollama/" + path, {
        method, headers: {origin: host, "X-Day18-UI": "ollama", "Content-Type": "application/json"},
        body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
      });
      return {status:res.status, data:await res.json()};
    };
  }
  let api = await start("", origin);
  const {hasCredential, ...initial} = (await api("config")).data;
  assert.equal(initial.baseUrl, "");
  assert.equal(initial.model, "");
  assert.equal((await api("models")).status, 503);
  assert.deepEqual(calls, []);
  const draft = {...initial, baseUrl: origin + "/"};
  const saved = await api("config", "PUT", draft);
  assert.equal(saved.status, 200);
  assert.equal(saved.data.baseUrl, origin);
  assert.equal(saved.data.model, "");
  assert.equal(saved.data.revision, 1);
  assert.deepEqual(calls, ["/api/tags", "/api/show"]);
  assert.equal((await api("request", "POST", request)).data.message.content, result.message.content);
  assert.equal(calls.at(-1), "/api/chat");
  api = await start("http://other.invalid", origin);
  assert.equal((await api("config")).data.baseUrl, origin);
  assert.equal((await api("models")).data.baseUrl, origin);
  assert.equal((await api("request", "POST", request)).status, 200);
  assert.equal(calls.at(-1), "/api/chat");
  const count = calls.length;
  api = await start("http://other.invalid", "");
  assert.equal((await api("config")).data.enabled, false);
  assert.equal((await api("request", "POST", request)).status, 503);
  assert.equal(calls.length, count);
});

test("discovery keeps every installed model and rejects embedding-only generation before chat", async () => {
  const entries = [
    ["chat-looking:small", ["embedding"]],
    ["embedding-looking:small", ["completion"]],
    ["dual:small", ["completion", "embedding"]],
    ["other:small", ["vision"]],
  ];
  const calls = [];
  const service = createOllamaProvider({
    baseUrl: "http://fixture.invalid",
    fetcher: async (url, options) => {
      calls.push(url);
      if (url.endsWith("/api/tags"))
        return Response.json({ models: entries.map(([name]) => ({ name })) });
      const { model } = JSON.parse(options.body);
      return Response.json({
        ...metadata,
        capabilities: entries.find(([id]) => id === model)[1],
      });
    },
  });
  const models = await service.discover();
  assert.deepEqual(
    models.map((m) => m.id),
    entries.map(([id]) => id),
  );
  const reply = await service.request({
    ...request,
    model: "chat-looking:small",
  });
  assert.equal(reply.status, 422);
  assert.match(reply.body.error, /conversational/);
  assert.ok(!calls.some((url) => url.endsWith("/api/chat")));
  assert.equal(calls.filter((url) => url.endsWith("/api/show")).length, 5);
});

test('native discovery configuration is UI-protected and never calls inference or credentials', async () => {
  let calls=0;
  const provider=createOllamaProvider({baseUrl:'http://fixture.test:11434',fetcher:async()=>{calls++;throw Error('No upstream calls expected');}});
  let response;
  await provider.route({method:'GET',headers:{host:'127.0.0.1:15173','x-day18-ui':'ollama'},socket:{remoteAddress:'127.0.0.1'}},'/api/providers/ollama/config',(status,body)=>{response={status,body};});
  assert.deepEqual(response,{status:200,body:{baseUrl:'http://fixture.test:11434'}});
  await provider.route({method:'GET',headers:{host:'127.0.0.1:15173'},socket:{remoteAddress:'127.0.0.1'}},'/api/providers/ollama/config',(status,body)=>{response={status,body};});
  assert.equal(response.status,403);assert.equal(calls,0);
});
