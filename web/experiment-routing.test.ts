import { afterEach, expect, it, vi } from "vitest";
import { createProviderRegistry } from "../shared/provider-registry";
import { Engine, type CredentialSource } from "./engine";
import { ollamaModel } from "../shared/ollama-protocol";
import { restoreExperimentRun } from "../shared/experiment-contract";
import type { AutomaticRouting } from "../shared/experiment-routing";
import type { Run } from "../shared/models";
import type { BatchTask } from "../shared/batch-tasks";

const make = (provider: string, model: string) => ({
  provider,
  model,
  maxTokens: 90,
  parameters: [
    { id: "cap", key: "max_output_tokens", value: "80", enabled: true },
  ],
});
const local = make("ollama", "local:a"),
  localB = make("ollama", "local:b");
const cloud = make("openai", "gpt-5.6-luna"),
  cloudB = make("openai", "gpt-5.6-terra");
const consoleModel = make("opencode-console", "kimi-k3");
const task: BatchTask = {
  id: "q",
  version: 1,
  question: "Multiply seven by six.",
  reference: "42",
  answerFormat: "integer",
};
const expert = {
  ...local,
  id: "expert",
  name: "Expert",
  rolePrompt: "Reply concisely.",
  description: "",
};
const hybrid = (primary = cloud, fallback = local): AutomaticRouting => ({
  mode: "hybrid",
  primary,
  fallback,
  maxGenerationTokens: 32,
  timeoutMs: 120000,
});
type Wire = (
  url: string,
  body: Record<string, any>,
  signal: AbortSignal,
) => Response | Promise<Response>;
function answer(model: string, text: string, finish = "stop") {
  if (model.startsWith("local:"))
    return Response.json({
      model,
      done: true,
      done_reason: finish,
      message: { role: "assistant", content: text },
      prompt_eval_count: 5,
      eval_count: 3,
    });
  if (model === "kimi-k3")
    return Response.json({
      model,
      choices: [{ finish_reason: finish, message: { content: text } }],
      usage: { prompt_tokens: 5, completion_tokens: 3 },
    });
  return Response.json({
    model,
    status: finish === "length" ? "incomplete" : "completed",
    incomplete_details: {
      reason: finish === "length" ? "max_output_tokens" : null,
    },
    output: [{ type: "message", content: [{ type: "output_text", text }] }],
    usage: {
      input_tokens: 5,
      output_tokens: 3,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
    },
  });
}
async function fixture(respond: Wire, onSave?: (snapshot: Run) => void) {
  const calls: { url: string; body: Record<string, any> }[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/models"))
      return Response.json({
        data: [
          {
            id: "kimi-k3",
            capabilities: { max_completion_tokens: true },
            limit: { context: 8192, output: 1024 },
          },
        ],
      });
    const body = JSON.parse(String(init.body));
    calls.push({ url, body });
    return respond(url, body, init.signal!);
  });
  vi.stubGlobal("fetch", fetcher);
  const registry = createProviderRegistry(
    undefined,
    {},
    {
      catalogStorage: () => undefined,
      ollamaDiscover: async () =>
        [local, localB].map((c) =>
          ollamaModel(c.model, {
            capabilities: ["completion"],
            model_info: {
              "general.architecture": "fixture",
              "fixture.context_length": 8192,
            },
          }),
        ),
    },
  );
  await registry.startDiscovery(["ollama", "opencode-console"]);
  const history: Run[] = [],
    checkpoints: Run[] = [];
  const engine = new Engine(
    () => {},
    registry,
    async (run) => {
      onSave?.(run);
      checkpoints.push(run);
    },
  );
  const run = (
    config: AutomaticRouting,
    tasks = [task],
    key: CredentialSource = () => "synthetic",
    signal?: AbortSignal,
  ) =>
    engine.executeRoutedBatch(
      tasks,
      expert,
      config,
      key,
      (r) => history.push(r),
      signal,
    );
  return { history, checkpoints, calls, run, engine, registry };
}
afterEach(() => vi.unstubAllGlobals());

it.each([
  [local, localB],
  [local, cloud],
  [cloud, local],
  [cloud, consoleModel],
  [cloud, cloudB],
])(
  "routes independently across configured wire models",
  async (first, second) => {
    const f = await fixture((_url, b) =>
      answer(b.model, b.model === first.model ? "1" : "42"),
    );
    await f.run(hybrid(first, second));
    expect(f.calls.map((c) => c.body.model)).toEqual([
      first.model,
      second.model,
    ]);
    for (const { body } of f.calls) {
      expect(
        body.options?.num_predict ??
          body.max_output_tokens ??
          body.max_completion_tokens,
      ).toBe(32);
      expect(body.input ?? body.messages.at(-1).content).toBe(task.question);
      expect(JSON.stringify(body)).not.toContain('"42"');
    }
    const r = f.history[0];
    expect(r.results).toHaveLength(1);
    expect(r.evaluations).toHaveLength(0);
    expect(r.results[0].expert).toEqual(expert);
    expect(
      r.results[0].attempts.map((a) => [
        a.route?.provider,
        a.actualModel,
        a.route?.check?.correctness,
      ]),
    ).toEqual([
      [first.provider, first.model, "incorrect"],
      [second.provider, second.model, "correct"],
    ]);
    expect(r.routingResult?.reason).toBe("accepted");
    expect(
      f.checkpoints.filter(
        (c) => c.results[0].attempts.at(-1)?.status === "running",
      ),
    ).toHaveLength(2);
    const restored = restoreExperimentRun(JSON.parse(JSON.stringify(r)));
    await f.engine.execute(restored, () => "synthetic", 0);
    await f.engine.execute(restored, () => "synthetic", undefined, true);
    await f.engine.execute(restored, () => "synthetic");
    expect(f.calls).toHaveLength(2);
  },
);

it.each([
  ["42", 1],
  ["4", 2],
])(
  "validates an output-limited primary on the saved-key path",
  async (text, count) => {
    const f = await fixture((_url, b) =>
      answer(
        b.model,
        b.model === cloud.model ? String(text) : "42",
        b.model === cloud.model ? "length" : "stop",
      ),
    );
    await f.run(
      hybrid(),
      [task],
      Object.assign(() => "", { saved: () => true }),
    );
    expect(f.calls).toHaveLength(Number(count));
    expect(f.calls[0].url).toBe("/api/credentials/openai/request");
    expect(f.calls[0].body.max_output_tokens).toBe(32);
    expect(f.history[0].routingResult?.reason).toBe("accepted");
  },
);

it.each([true, false])(
  "withholds fallback for a structured refusal, saved=%s",
  async (saved) => {
    const f = await fixture(() =>
      Response.json({
        model: cloud.model,
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "refusal", refusal: "declined" }],
          },
        ],
      }),
    );
    await f.run(
      hybrid(),
      [task],
      Object.assign(() => (saved ? "" : "synthetic"), { saved: () => saved }),
    );
    expect(f.calls.map((c) => c.body.model)).toEqual([cloud.model]);
    expect(f.history[0].routingResult?.reason).toBe("refusal");
  },
);
it("skips an unaffordable candidate and shares one token allowance across questions", async () => {
  const f = await fixture((_url, b) => answer(b.model, "42"));
  const config = { ...hybrid(), maxCostUsd: 0 };
  await f.run(config);
  expect(f.calls.map((c) => c.body.model)).toEqual([local.model]);
  const quote = f.history[0].results[0].attempts[0].route!.quote;
  await f.run(
    {
      ...config,
      mode: "budget",
      candidates: [cloud, local],
      maxTotalTokens: quote.input + quote.output,
    },
    [task, { ...task, id: "q2" }],
  );
  expect(f.calls.map((c) => c.body.model)).toEqual([local.model, local.model]);
  expect(f.history.slice(1).map((r) => r.snapshot.routing?.groupId)).toEqual(
    Array(2).fill(f.history[1].snapshot.routing?.groupId),
  );
  expect(f.history[2].routingResult?.decisions.map((d) => d.reason)).toContain(
    "token-budget",
  );
});
it("awaits attempt timeout cleanup before switching and retains uncertain exposure", async () => {
  let cleaned = false;
  const f = await fixture((_url, b, signal) =>
    b.model === cloud.model
      ? new Promise<Response>((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              cleaned = true;
              reject(signal.reason);
            },
            { once: true },
          );
        })
      : (expect(cleaned).toBe(true), answer(b.model, "42")),
  );
  await f.run({ ...hybrid(), timeoutMs: 30 });
  expect(f.calls.map((c) => c.body.model)).toEqual([cloud.model, local.model]);
  const first = f.history[0].results[0].attempts[0];
  expect(first.route?.reason).toBe("timeout");
  expect(first.route?.allowance).toEqual(first.route?.quote);
  expect(first.usage).toBeUndefined();
});
it("uses failed provider receipts and prevents an attempt-limit retry", async () => {
  const f = await fixture((_url, b) =>
    Response.json(
      {
        model: b.model,
        usage: { input_tokens: 5, output_tokens: 2 },
        error: { message: "temporary" },
      },
      { status: 503 },
    ),
  );
  await f.run({ ...hybrid(), maxAttempts: 1 });
  const r = f.history[0],
    a = r.results[0].attempts[0];
  expect(a.route?.reason).toBe("recoverable");
  expect(a.usage).toMatchObject({ input: 5, output: 2 });
  expect(r.routingResult?.reason).toBe("attempt-limit");
  await f.engine.execute(r, () => "", 0);
  expect(f.calls.map((c) => c.body.model)).toEqual([cloud.model]);
});
it("stops on explicit cancellation", async () => {
  const control = new AbortController();
  const f = await fixture((_url, b) => {
    control.abort();
    return answer(b.model, "1");
  });
  await f.run(hybrid(), [task], () => "synthetic", control.signal);
  expect(f.calls.map((c) => c.body.model)).toEqual([cloud.model]);
  expect(f.history[0].routingResult?.reason).toBe("cancelled");
});
it.each(["before", "after"])(
  "stops the batch if the %s-dispatch checkpoint fails",
  async (phase) => {
    const f = await fixture(
      (_url, b) => answer(b.model, "1"),
      (r) => {
        const a = r.results[0].attempts[0];
        if (
          a &&
          (phase === "before" ? a.status === "running" : a.route?.reason)
        )
          throw Error("storage unavailable");
      },
    );
    await expect(
      f.run(hybrid(), [task, { ...task, id: "q2" }]),
    ).rejects.toThrow("storage unavailable");
    expect(f.calls.map((c) => c.body.model)).toEqual(
      phase === "before" ? [] : [cloud.model],
    );
    expect(f.history).toHaveLength(1);
    expect(f.history[0].interrupted).toBe(true);
  },
);

it("round-trips each real engine checkpoint through the revisioned SQLite repository", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  // @ts-expect-error The backend repository is native JavaScript.
  const repository = await import("../backend/experiment-repository.mjs");
  const { createExperimentRepository } = repository;
  const { emptyExperimentWorkspace } = await import("../shared/experiment-contract");
  const db = new DatabaseSync(":memory:");
  try {
    const repo = createExperimentRepository(db);
    const config = hybrid();
    repo.create("fixture", "Routing", {
      ...emptyExperimentWorkspace(),
      routing: config,
      tasks: [task],
    });
    let revision = 0;
    const f = await fixture(
      (_url, b) => answer(b.model, b.model === cloud.model ? "0" : "42"),
      (r) => {
        revision = repo.saveRun(
          "fixture",
          r.id,
          JSON.parse(JSON.stringify(r)),
          revision,
        ).revision;
      },
    );
    repo.saveStrategy(config,null);
    await f.run(repo.strategies().hybrid);
    repo.saveStrategy({...config,maxGenerationTokens:16},config);
    const record = createExperimentRepository(db).get("fixture");
    expect(record.runs[0].run.snapshot.routing.config).toEqual(config);
    expect(record.runs[0].run.routingResult.batchConsumed).toEqual(f.history[0].routingResult?.batchConsumed);
    expect(repo.strategies().hybrid.maxGenerationTokens).toBe(16);
    expect(record.workspace.routing).toEqual(config);
    expect(record.runs[0].run).toEqual(
      JSON.parse(JSON.stringify(f.history[0])),
    );
    const edited = structuredClone(record.runs[0].run);
    edited.results[0].attempts[0].route.quote.input++;
    expect(() =>
      repo.saveRun("fixture", edited.id, edited, revision),
    ).toThrow();
    const pending = f.checkpoints.find(
      (r) =>
        r.results[0].attempts.length === 2 &&
        r.results[0].attempts[1].status === "running",
    )!;
    repo.create(
      "interruption",
      "Interrupted engine",
      emptyExperimentWorkspace(),
    );
    const interruptedDoc = { ...pending, id: "interrupted-checkpoint" };
    repo.saveRun(
      "interruption",
      interruptedDoc.id,
      JSON.parse(JSON.stringify(interruptedDoc)),
      0,
    );
    const restored = createExperimentRepository(db).get("interruption").runs[0]
      .run as Run;
    expect(restored.interrupted).toBe(true);
    expect(restored.results[0].attempts[0]).toEqual(
      pending.results[0].attempts[0],
    );
    await f.engine.execute(restored, () => "synthetic");
    expect(f.calls).toHaveLength(2);
  } finally {
    db.close();
  }
});

it.each([401, 403, 400])(
  "stops instead of switching after HTTP %s",
  async (status) => {
    const f = await fixture(() =>
      Response.json({ error: { message: "fixture" } }, { status }),
    );
    await f.run(hybrid());
    expect(f.calls.map((c) => c.body.model)).toEqual([cloud.model]);
    expect(f.history[0].routingResult?.reason).toBe(
      status === 400 ? "ambiguous" : "policy-denied",
    );
  },
);
it("chooses the cheapest executable model regardless of configured order", async () => {
  const f = await fixture((_url, b) => answer(b.model, "42"));
  await f.run({
    mode: "budget",
    candidates: [cloud, local],
    maxCostUsd: 1,
    timeoutMs: 1000,
    maxGenerationTokens: 32,
  });
  expect(f.calls.map((c) => c.body.model)).toEqual([local.model]);
});

it("retains the timeout quote against later cloud dispatches in the same group", async () => {
  const f = await fixture((_url, b) => answer(b.model, "42"));
  await f.run(hybrid()); // obtain an actual quote for the same frozen request
  const maxCostUsd = f.history[0].results[0].attempts[0].route!.quote.usd!;
  const timeout = await fixture((_url, b) =>
    b.model === cloud.model
      ? Response.json({ error: { message: "timeout" } }, { status: 408 })
      : answer(b.model, "42"),
  );
  await timeout.run({ ...hybrid(), maxCostUsd }, [
    task,
    { ...task, id: "next" },
  ]);
  expect(timeout.calls.map((c) => c.body.model)).toEqual([
    cloud.model,
    local.model,
    local.model,
  ]);
  const failed = timeout.history[0].results[0].attempts[0];
  expect(failed.route?.allowance?.usd).toBe(maxCostUsd);
  expect(failed.usage).toBeUndefined();
  expect(timeout.history[1].routingResult?.decisions[0].reason).toBe(
    "cost-budget",
  );
});

it("keeps a capped custom cloud endpoint with unknown pricing out of dispatch", async () => {
  const f = await fixture((_url, b) => answer(b.model, "42"));
  f.registry.setEndpoint(
    "openai",
    "https://example.invalid/v1/responses",
    true,
  );
  await f.run({ ...hybrid(), maxCostUsd: 1 });
  expect(f.history[0].routingResult?.decisions[0].reason).toBe("unknown-price");
  expect(f.calls.map((c) => c.body.model)).toEqual([local.model]);
});

it("stops after invalid array answers and leaves successful HTTP receipts intact", async () => {
  const f = await fixture((_url, b) =>
    answer(b.model, b.model === cloud.model ? "array: [4]" : "[9]"),
  );
  await f.run(hybrid(), [
    { ...task, answerFormat: "integer-array", reference: "[0,4,16]" },
  ]);
  expect(f.calls.map((c) => c.body.model)).toEqual([cloud.model, local.model]);
  expect(f.history[0].routingResult?.reason).toBe("attempt-limit");
  expect(
    f.history[0].results[0].attempts.map((a) => [a.status, a.route?.reason]),
  ).toEqual([
    ["succeeded", "invalid-format"],
    ["succeeded", "incorrect"],
  ]);
});

it("makes no provider request when eligibility changes during the pending checkpoint", async () => {
  let disable = () => {};
  const f = await fixture(
    (_url, b) => answer(b.model, "42"),
    (run) => {
      if (run.results[0].attempts.at(-1)?.status === "running") disable();
    },
  );
  disable = () => {
    f.registry.get(cloud.provider)!.executionAvailable = false;
  };
  await expect(f.run(hybrid())).rejects.toThrow(/eligibility changed/);
  expect(f.calls).toHaveLength(0);
  expect(f.history[0].interrupted).toBe(true);
});

it.each(["daily_budget","daily_requests","busy"])("shows %s and stops before a second provider or a batch charge",async limitCode=>{
  const f=await fixture(()=>Response.json({limitCode,error:"Fixture admission message"},{status:403}));
  await f.run(hybrid(),[task],Object.assign(()=>"",{saved:()=>true}));
  expect(f.calls).toHaveLength(1);
  const run=f.history[0];
  expect(run.routingResult?.reason).toBe("policy-denied");
  expect(run.routingResult?.batchConsumed).toMatchObject({tokens:0,usd:0});
  expect(run.results[0].attempts[0]).toMatchObject({dispatched:false,error:"Fixture admission message"});
});

it("uses the saved connection under daily limits even with a browser key selected",async()=>{
  vi.stubGlobal("document",{documentElement:{hasAttribute:(key:string)=>key==="data-server-only"}});
  const f=await fixture((_url,body)=>answer(body.model,"42"));
  await f.run(hybrid(),[task],Object.assign(()=>"synthetic",{saved:()=>true}));
  expect(f.calls.map(c=>c.url)).toEqual(["/api/credentials/openai/request"]);
});
