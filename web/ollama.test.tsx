import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createProviderRegistry } from "../shared/provider-registry";
import { ollamaAdapter } from "../shared/ollama-adapter";
import { ollamaModel, ollamaOptions } from "../shared/ollama-protocol";
import { ModelParametersEditor } from "./model-parameters-editor";
import { modelParameterDefinitions } from "../shared/model-parameters";
import { generationReadiness } from "./generation";
import {
  createManagerLlmAdapter,
  buildManagerRequestBody,
} from "../shared/manager-llm-adapter";
import { resultMetadataRows } from "./result-metadata";
import { isCredentialProvider } from "../shared/active-providers";
const model = ollamaModel("fixture:small", {
  capabilities: ["completion", "tools", "thinking"],
  thinking: { values: [true, false] },
  model_info: {
    "general.architecture": "fixture",
    "fixture.context_length": 32768,
  },
});
const settings = { provider: "ollama", model: model.id, maxTokens: 128 };
const payload = {
  model: model.id,
  done: true,
  message: { content: "Synthetic" },
  prompt_eval_count: 40,
  eval_count: 10,
  eval_duration: 2000000000,
};
const registry = async () => {
  const r = createProviderRegistry(
    undefined,
    {},
    { ollamaDiscover: async () => [model] },
  );
  await r.get("ollama")!.discover!();
  return r;
};
it("registers native Ollama without credential registration or default model substitution", async () => {
  const r = await registry();
  expect(r.executionOptions().map((p) => p.id)).toEqual([
    "openai",
    "opencode-console",
    "ollama",
  ]);
  expect(isCredentialProvider("ollama")).toBe(false);
  expect(r.modelOptionsFor("ollama")).toEqual([model.id]);
  expect(
    r.get("ollama")!.validate({ ...settings, model: "missing" }),
  ).toContain("unavailable");
  expect(generationReadiness(r, settings, false)).toBeUndefined();
});
it("maps native single-request schema, options and metrics", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(payload));
  const execute = ollamaAdapter(() => model, fetcher);
  const result = await execute("", {
    settings: {
      ...settings,
      parameters: [{ id: "t", key: "think", value: "false", enabled: true }],
    },
    instructions: "System",
    input: "User",
    schema: { type: "object" },
  });
  expect(result).toMatchObject({
    status: "succeeded",
    usage: { input: 40, output: 10 },
    timing: { tokensPerSecond: 5 },
  });
  const body = JSON.parse(fetcher.mock.calls[0][1]!.body as string);
  expect(body).toMatchObject({
    model: model.id,
    stream: false,
    think: false,
    options: { num_predict: 128 },
    messages: [
      { role: "system", content: "System" },
      { role: "user", content: "User" },
    ],
    format: { type: "object" },
  });
  expect(fetcher.mock.calls[0][0]).toBe("/api/providers/ollama/request");
});
it.each([
  { reasoning: "high" },
  { parameters: [{ id: "bad", key: "model", value: "other", enabled: true }] },
  { parameters: [{ id: "bad", key: "top_k", value: "-1", enabled: true }] },
])(
  "rejects unsupported native settings before generation: %j",
  async (extra) => {
    const fetcher = vi.fn();
    const result = await ollamaAdapter(() => model, fetcher)("", {
      settings: { ...settings, ...extra },
      instructions: "",
      input: "x",
    });
    expect(result.status).toBe("failed");
    expect(fetcher).not.toHaveBeenCalled();
  },
);
it("shows native Ollama controls in the shared table without offering foreign reasoning levels", async () => {
  const providers = await registry();
  const html = renderToStaticMarkup(
    <ModelParametersEditor registry={providers}
      settings={{...settings,parameters:[{id:"t",key:"think",enabled:true,value:"true"}]}}
      onChange={() => {}} />,
  );
  expect(html).toContain('aria-label="Model parameters"');
  expect(html).toContain('aria-label="Enable think"');
  expect(html).toContain('aria-label="Delete think"');
  expect(modelParameterDefinitions(providers.get("ollama"), model.id).map(row => row.label))
    .toEqual(["Thinking","Temperature","Top P","Top K","Context length","Repetition window","Repetition penalty","Seed","Stop sequences","Maximum output tokens"]);
  expect(html).not.toContain("Reasoning effort");
  expect(() =>
    ollamaOptions(
      {
        ...settings,
        parameters: [{ id: "t", key: "think", value: "false", enabled: true }],
      },
      { ...model, thinking: [true] },
    ),
  ).toThrow("Thinking");
});
it("uses explicit Ollama output and context overrides only while enabled", () => {
  const rows = [
    { id: "output", key: "max_output_tokens", value: "1024", enabled: true },
    { id: "context", key: "num_ctx", value: "2048", enabled: true },
    { id: "think", key: "think", value: "false", enabled: true },
    { id: "seed", key: "seed", value: "7", enabled: false },
  ];
  expect(ollamaOptions({ ...settings, parameters: rows }, model)).toEqual({
    options: { num_ctx: 2048, num_predict: 1024 }, think: false,
  });
  expect(ollamaOptions({ ...settings, parameters: rows.map(row => ({ ...row, enabled: false })) }, model)).toEqual({
    options: { num_ctx: model.contextWindow, num_predict: settings.maxTokens },
  });
  expect(() => ollamaOptions({ ...settings, parameters: [
    ...rows, { id: "too-small", key: "num_ctx", value: "1024", enabled: true },
  ] }, model)).toThrow("Invalid native Ollama parameters");
  const narrow = rows.map(row => row.key === "num_ctx" ? { ...row, value: "1024" } : row);
  expect(() => ollamaOptions({ ...settings, parameters: narrow }, model)).toThrow("smaller than context length");
});
it("preserves authorized pair across selection changes and auxiliary calls without fallback", async () => {
  const r = await registry();
  const calls: any[] = [];
  let release!: () => void;
  let started!: () => void;
  const entered = new Promise<void>((r) => (started = r)),
    gate = new Promise<void>((r) => (release = r));
  const config = {
    providerId: "ollama" as const,
    model: model.id,
    apiKey: "",
    registry: r,
    transport: async (provider: string, body: Record<string, unknown>) => {
      calls.push({ provider, body });
      if (calls.length === 1) {
        started();
        await gate;
      }
      return { status: 200, body: payload };
    },
  };
  const adapter = createManagerLlmAdapter(config);
  const first = adapter.complete({
    messages: [{ role: "user", content: "Question" }],
    tools: [],
  });
  await entered;
  config.model = "different";
  release();
  await first;
  await adapter.context!.summarize("History");
  await adapter.complete({
    messages: [{ role: "user", content: "Repair" }],
    tools: [],
    memoryProposal: true,
  });
  expect(
    calls.every((c) => c.provider === "ollama" && c.body.model === model.id),
  ).toBe(true);
});
it("native tool history uses object arguments and tool_name", () => {
  const body = buildManagerRequestBody({
    providerId: "ollama",
    model: model.id,
    outputTokens: 128,
    tools: [],
    messages: [
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "c", toolId: "calculate", arguments: { x: 1 } }],
      },
      { role: "tool", content: "2", toolCallId: "c", toolName: "calculate" },
    ],
  });
  expect(body.messages).toEqual([
    {
      role: "assistant",
      content: "",
      tool_calls: [{ function: { name: "calculate", arguments: { x: 1 } } }],
    },
    { role: "tool", content: "2", tool_name: "calculate" },
  ]);
});
it("comparison detail reuses timing metadata while local inference cost is not applicable", () => {
  const rows = resultMetadataRows(
    { expert: settings, attempts: [] } as any,
    {
      status: "succeeded",
      id: "x",
      text: "x",
      ms: 10,
      timing: { generationMs: 2000, tokensPerSecond: 5 },
    },
    false,
  );
  expect(rows.metrics).toContainEqual([
    "Generation Speed (tokens/sec)",
    "5.00",
  ]);
  expect(rows.metrics).toContainEqual(["Request cost (USD)", "N/A"]);
});
it("Week 1 engine executes the native adapter without consulting a credential resolver", async () => {
  const { Engine, createRun } = await import("./engine");
  const r = await registry();
  const execute = vi.fn<import("../shared/provider-contract").Adapter>(async () => ({
    status: "succeeded" as const,
    text: "Synthetic",
    ms: 1,
    actualModel: model.id,
    usage: { input: 40, output: 10 },
    timing: { tokensPerSecond: 5 },
  }));
  r.get("ollama")!.execute = execute;
  const key = vi.fn(() => {
    throw Error("Unexpected credential access");
  });
  const expert = {
    ...settings,
    id: "e",
    name: "Synthetic",
    description: "Fixture",
    rolePrompt: "Answer briefly",
  };
  const run = createRun(
    "Synthetic question",
    "",
    [expert],
    model.id,
    "ollama",
    r,
    settings,
    "current-v1",
  );
  await new Engine(() => {}, r).execute(run, key);
  expect(run.results[0].attempts[0]).toMatchObject({
    status: "succeeded",
    usage: { input: 40, output: 10 },
    timing: { tokensPerSecond: 5 },
  });
  expect(key).not.toHaveBeenCalled();
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0][0]).toBe("");
});

it("retains installed model types in the catalog but selects only local conversational capabilities", async () => {
  const { ProviderModelTable } = await import("./provider-model-table");
  const entries = [
    ["chat-looking:small", ["embedding"]],
    ["embedding-looking:small", ["completion"]],
    ["dual:small", ["completion", "embedding"]],
    ["other:small", ["vision"]],
  ] as const;
  const models = entries.map(([id, capabilities]) =>
    ollamaModel(id, {
      capabilities,
      model_info: {
        "general.architecture": "fixture",
        "fixture.context_length": 1024,
      },
    }),
  );
  // A small embedding context is valid catalog metadata; conversation execution still requires a usable budget.
  const conversational = entries
    .filter(([, caps]) => (caps as readonly string[]).includes("completion"))
    .map(([id, capabilities]) =>
      ollamaModel(id, {
        capabilities,
        model_info: {
          "general.architecture": "fixture",
          "fixture.context_length": 32768,
        },
      }),
    );
  const discovered = models.map(
    (m) => conversational.find((c) => c.id === m.id) ?? m,
  );
  const r = createProviderRegistry(
    undefined,
    {},
    { ollamaDiscover: async () => discovered },
  );
  await r.get("ollama")!.discover!();
  expect(r.get("ollama")!.catalog()).toEqual(entries.map(([id]) => id));
  expect(r.modelKinds("ollama", "chat-looking:small")).toEqual(["embedding"]);
  expect(r.modelKinds("ollama", "embedding-looking:small")).toEqual([
    "conversational",
  ]);
  expect(r.modelKinds("ollama", "dual:small")).toEqual([
    "conversational",
    "embedding",
  ]);
  expect(r.modelKinds("ollama", "other:small")).toEqual([]);
  expect(r.modelOptionsFor("ollama")).toEqual([
    "embedding-looking:small",
    "dual:small",
  ]);
  expect(
    r.get("ollama")!.validate({ ...settings, model: "chat-looking:small" }),
  ).toContain("conversational");
  const html = renderToStaticMarkup(
    <ProviderModelTable
      ids={r.get("ollama")!.catalog()}
      provider="ollama"
      selectedModel=""
      view="models"
      registry={r}
      onConfigure={() => {}}
    />,
  );
  for (const [id] of entries) expect(html).toContain(id);
  expect(html).toContain("Embedding");
  expect(html).toContain("Conversational");
  expect(html).toContain("Unavailable");
});
it("preserves structured timeout receipts and partial metrics without guessing from elapsed time", async () => {
  const execute = ollamaAdapter(
    () => model,
    async () =>
      Response.json(
        {
          ...payload,
          done: false,
          message: { content: "Partial" },
          failure: {
            category: "timeout",
            summary: "Timed out",
            timeoutMs: 37000,
          },
        },
        { status: 504 },
      ),
  );
  const r = await execute("", {
    settings,
    instructions: "System",
    input: "User",
  });
  expect(r).toMatchObject({
    status: "timed-out",
    text: "Partial",
    usage: { input: 40, output: 10 },
    timing: { tokensPerSecond: 5 },
    failure: { category: "timeout", timeoutMs: 37000 },
  });
});
it.each([
  [new DOMException("Timeout", "TimeoutError"), "timed-out"],
  [new Error("timeout text is not evidence"), "failed"],
] as const)(
  "uses structured fetch error classification: %s",
  async (error, status) => {
    const execute = ollamaAdapter(
      () => model,
      async () => {
        throw error;
      },
    );
    const r = await execute("", {
      settings,
      instructions: "System",
      input: "User",
    });
    expect(r.status).toBe(status);
    expect(r.executionParameters).toMatchObject({
      options: { num_predict: 128 },
    });
    if (status === "timed-out") expect(r.failure?.timeoutMs).toBe(120000);
    else expect(r.failure?.category).not.toBe("timeout");
  },
);
it("separates native failure attribution from proxy fallback decisions", async () => {
  const { routingOutcome } = await import("../shared/experiment-routing");
  for (const [proxyStatus, upstreamStatus, nativeFailure, category, reason] of [
    [502,429,undefined,"rate_limit","recoverable"],
    [502,401,undefined,"authentication","policy-denied"],
    [502,402,undefined,"payment","policy-denied"],
    [502,403,undefined,"permission","policy-denied"],
    [503,null,"transport","transport","recoverable"],
    [422,200,"protocol","malformed_response","ambiguous"],
    [409,null,"cancelled","cancelled","ambiguous"],
  ] as const) {
    const adapter = ollamaAdapter(() => model, async () =>
      Response.json({upstreamStatus,nativeFailure}, {status:proxyStatus}));
    const outcome = await adapter("", {settings,instructions:"",input:"Test"});
    expect(outcome.failure?.category).toBe(category);
    expect(outcome.failure?.httpStatus).toBe(upstreamStatus ?? undefined);
    expect(routingOutcome({id:"fixture",...outcome},false,false)).toMatchObject({reason});
  }
});

it("marks rejected configurations before contacting the provider", async () => {
  const { Engine, createRun } = await import("./engine");
  const r = await registry();
  const execute = vi.fn();
  r.get("ollama")!.execute = execute;
  const expert = {...settings,id:"e",name:"Test",description:"Fixture",rolePrompt:"Answer briefly"};
  const run = createRun("Test", "", [expert],model.id,"ollama",r,settings,"current-v1");
  r.get("ollama")!.onEndpointChanged?.();
  await new Engine(() => {}, r).execute(run, () => "");
  expect(execute).not.toHaveBeenCalled();
  expect(run.results[0].attempts[0]).toMatchObject({status:"failed",dispatched:false});
});
