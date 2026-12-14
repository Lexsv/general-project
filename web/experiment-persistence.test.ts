import { it, expect, vi } from "vitest";
import { createProviderRegistry } from "../shared/provider-registry";
import { ollamaModel } from "../shared/ollama-protocol";
import { Engine, createRun } from "./engine";
import { ExperimentWriter } from "./experiment-api";
import { Engine as StreamingEngine, createRun as createStreamingRun } from "./experiment-execution";
import { tokenCost, tokenPricing } from "../shared/token-billing";
import { DEFAULT_ENDPOINTS } from "../shared/provider-endpoints";
import type { ExecutionEvent } from "../shared/execution-events";
import {
  emptyExperimentWorkspace,
  restoreExperimentRun,
} from "../shared/experiment-contract";
import type { Run, Expert } from "../shared/models";

it.each(["delta", "checkpoint"] as const)("keeps the persisted receipt and terminal consistent when Stop occurs at %s", async (stopAt) => {
  const model = "gpt-5.6-luna", controller = new AbortController();
  const run = createStreamingRun("Fixture question", "", [{id:"e", name:"Expert", description:"", rolePrompt:"Fixture", provider:"openai", model, maxTokens:128}], model);
  const frames = [
    {usage:{input_tokens:100,output_tokens:10,input_tokens_details:{cached_tokens:80}}},
    {usage:{input_tokens_details:{cache_write_tokens:0}}},
    {type:"response.output_text.delta",delta:"Answer"},
    {type:"response.completed",response:{status:"completed",model,output:[{type:"message",content:[{type:"output_text",text:"Answer"}]}]}},
  ];
  vi.stubGlobal("fetch",vi.fn(async (url:string)=>url===DEFAULT_ENDPOINTS.openai
    ? new Response(frames.map(frame=>`data: ${JSON.stringify({model,...frame})}\n\n`).join(""),{headers:{"content-type":"text/event-stream"}})
    : Response.json({})));
  const events: ExecutionEvent[] = [], checkpoints: Run[] = [];
  try {
    await new StreamingEngine(()=>{},undefined,{},undefined,async snapshot=>{
      checkpoints.push(snapshot);
      if (stopAt === "checkpoint" && snapshot.results[0].attempts[0]?.status === "succeeded") controller.abort();
    }).execute(run, "synthetic", undefined, false, controller.signal, event=>{
      events.push(event);
      if (stopAt === "delta" && event.type === "text-delta") controller.abort();
    });
    expect(controller.signal.aborted).toBe(true);
    const persisted = checkpoints.at(-1)?.results[0].attempts[0];
    const usage = {input:100,output:10,cachedInput:80,cacheWriteInput:0};
    const expectedCost = tokenCost(usage,tokenPricing("openai",model,DEFAULT_ENDPOINTS.openai,usage.input));
    expect(expectedCost).toBeGreaterThan(0);
    expect(persisted?.cost?.usd).toBe(expectedCost);
    expect(persisted?.usage).toMatchObject(usage);
    expect(persisted?.status).toBe(stopAt === "delta" ? "failed" : "succeeded");
    expect(persisted?.text).toBe(stopAt === "delta" ? "" : "Answer");
    expect(events.at(-1)?.type).toBe(stopAt === "delta" ? "cancelled" : "completed");
  } finally { vi.unstubAllGlobals(); }
});

async function fixture() {
  const metadata = ollamaModel("fixture:chat", {
    capabilities: ["completion", "tools"],
    model_info: {
      "general.architecture": "fixture",
      "fixture.context_length": 8192,
    },
  });
  const registry = createProviderRegistry(
    undefined,
    {},
    { catalogStorage: () => undefined, ollamaDiscover: async () => [metadata] },
  );
  await registry.startDiscovery(["ollama"]);
  const expert: Expert = {
    id: "e",
    name: "Expert",
    description: "",
    rolePrompt: "Synthetic",
    provider: "ollama",
    model: metadata.id,
    maxTokens: 128,
    parameters: [
      { id: "temperature", key: "temperature", value: "0.4", enabled: true },
    ],
  };
  const run = createRun(
    "Question",
    "",
    [expert, { ...expert, id: "failed", rolePrompt: "fail" }],
    "",
    "ollama",
    registry,
    { provider: "ollama", model: metadata.id, maxTokens: 128 },
    "current-v1",
    undefined,
    "Preserved rubric",
  );
  return { registry, run };
}
it("checkpoints before inference and after every completed or failed receipt, with immutable actual settings", async () => {
  const { registry, run } = await fixture();
  const snapshots: Run[] = [];
  registry.get("ollama")!.execute = async (_key, request) => {
    expect(
      snapshots.some(
        (s) =>
          s.results
            .find((r) => r.expert.rolePrompt === request.instructions)
            ?.attempts.at(-1)?.status === "running",
      ),
    ).toBe(true);
    return {
      status: request.instructions === "fail" ? "failed" : "succeeded",
      text: request.instructions === "fail" ? "" : "Answer",
      ms: 100,
      actualModel: request.settings.model,
      usage: { input: 40, output: 10 },
      timing: { generationMs: 50, tokensPerSecond: 200 },
      executionParameters: { temperature: 0.4 },
      ...(request.instructions === "fail"
        ? { error: "Synthetic failure" }
        : {}),
    };
  };
  await new Engine(
    () => {},
    registry,
    async (s) => {
      snapshots.push(s);
    },
  ).execute(run, () => {
    throw Error("No credentials");
  });
  expect(snapshots.at(-1)).toEqual(run);
  expect(run.busy).toBe(false);
  expect(run.results.map((r) => r.attempts[0].status)).toEqual([
    "succeeded",
    "failed",
  ]);
  expect(
    snapshots.some(
      (s) =>
        s.busy &&
        s.results.some((r) => r.attempts.at(-1)?.status === "succeeded"),
    ),
  ).toBe(true);
  expect(run.snapshot.evaluationCriteria).toBe("Preserved rubric");
  const restored = restoreExperimentRun({ ...run, busy: true });
  expect(restored.interrupted).toBe(true);
  expect(restored.results).toEqual(run.results);
});
it("a failed checkpoint prevents inference and does not restart pending work", async () => {
  const { registry, run } = await fixture();
  const execute = vi.fn();
  registry.get("ollama")!.execute = execute;
  await expect(
    new Engine(
      () => {},
      registry,
      async () => {
        throw Error("Disk unavailable");
      },
    ).execute(run, () => ""),
  ).rejects.toThrow("Disk unavailable");
  expect(execute).not.toHaveBeenCalled();
  expect(run.busy).toBe(false);
});
it("writer serializes revisioned saves and retains failed results for save-only retry", async () => {
  const { run } = await fixture();
  let revision = 0,
    fail = false;
  const snapshots: unknown[] = [];
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (_url, init) => {
      const body = JSON.parse(init!.body as string);
      expect(body.expectedRevision).toBe(revision);
      if (fail) throw Error("offline");
      snapshots.push(body.run);
      return Response.json({ revision: ++revision });
    });
  try {
    const writer = new ExperimentWriter("experiment", 1);
    await Promise.all([
      writer.saveRun(run),
      writer.saveRun({ ...run, busy: true }),
    ]);
    expect(writer.versions.get(run.id)).toBe(2);
    fail = true;
    await expect(writer.saveRun({ ...run, busy: false })).rejects.toThrow();
    expect(writer.dirty).toBe(true);
    fail = false;
    await writer.retry();
    expect(writer.dirty).toBe(false);
    expect(writer.versions.get(run.id)).toBe(3);
    expect(snapshots).toHaveLength(3);
  } finally {
    fetcher.mockRestore();
  }
});
it("workspace serialization contains only experiment configuration and never credential state", () => {
  const workspace = emptyExperimentWorkspace();
  expect(Object.keys(workspace)).not.toContain("credentials");
  expect(workspace.experts).toEqual([]);
});
it("waits for already-dispatched receipts when a completed-result checkpoint fails", async () => {
  const { registry, run } = await fixture();
  const snapshots: Run[] = [];
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  registry.get("ollama")!.execute = async (_key, request) => {
    if (request.instructions === "fail") await pending;
    return {
      status: "succeeded",
      text: request.instructions,
      ms: 100,
      usage: { input: 40, output: 10 },
    };
  };
  let failed = false;
  const promise = new Engine(
    () => {},
    registry,
    async (checkpoint) => {
      snapshots.push(checkpoint);
      if (
        !failed &&
        checkpoint.results[0].attempts[0]?.status === "succeeded"
      ) {
        failed = true;
        finish();
        throw Error("Transient save failure");
      }
    },
  ).execute(run, () => "");
  await expect(promise).rejects.toThrow("Transient save failure");
  expect(run.results.every((r) => r.attempts[0]?.status === "succeeded")).toBe(
    true,
  );
  expect(snapshots.at(-1)?.results.map((r) => r.attempts[0].usage)).toEqual([
    { input: 40, output: 10 },
    { input: 40, output: 10 },
  ]);
  expect(snapshots.at(-1)?.busy).toBe(false);
});
it("deletion keeps client revisions on failure and serializes with saves; clear removes all known run revisions", async () => {
  const { run } = await fixture();
  const writer = new ExperimentWriter("synthetic", 1);
  let fail = false;
  const requests: Array<{ url: string; method: string; body: any }> = [];
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url, init) => {
      requests.push({
        url: String(url),
        method: init!.method!,
        body: JSON.parse(init!.body as string),
      });
      return fail
        ? Response.json({ error: "conflict" }, { status: 409 })
        : Response.json({ revision: 1, deleted: true, cleared: true });
    });
  try {
    await writer.saveRun(run);
    fail = true;
    await expect(writer.deleteRun(run.id)).rejects.toThrow("changed elsewhere");
    expect(writer.versions.get(run.id)).toBe(1);
    fail = false;
    await writer.deleteRun(run.id);
    expect(writer.versions.has(run.id)).toBe(false);
    const copy = { ...run, id: "second" };
    await writer.saveRun(copy);
    await writer.clearRuns();
    expect(writer.versions.size).toBe(0);
    expect(requests.at(-1)?.body).toEqual({ expectedRevisions: { second: 1 } });
    expect(requests.find((r) => r.method === "DELETE")?.body).toEqual({
      expectedRevision: 1,
    });
  } finally {
    fetcher.mockRestore();
  }
});
