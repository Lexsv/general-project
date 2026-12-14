import { afterEach, expect, it, vi } from "vitest";
import { executeWithSavedProvider } from "./saved-provider-execution";
import { openCodeAdapter } from "../shared/opencode-adapter";
import { respond } from "../shared/openai";
import { requestCost } from "../shared/request-cost";

const settings = { model: "gpt-4o-mini", maxTokens: 128 };
const request = { settings, instructions: "Synthetic role", input: "Synthetic input" };
const known = { input_tokens: 40, output_tokens: 10 };
afterEach(() => vi.unstubAllGlobals());

it("retains a saved failure receipt and prices it only with known model provenance", async () => {
  const fetcher = vi.fn()
    .mockImplementationOnce(() => Response.json({ usage: known, model: settings.model }, { status: 502 }))
    .mockImplementationOnce(() => Response.json({ usage: known }, { status: 502 }))
    .mockImplementationOnce(() => Response.json({ error: "no receipt" }, { status: 502 }));
  vi.stubGlobal("fetch", fetcher);
  const failed = await executeWithSavedProvider("openai", settings, request.instructions, request.input);
  expect(failed).toMatchObject({status: "failed", usage: {input: 40, output: 10}});
  expect(requestCost({id: "one", ...failed}, "openai")?.usd).toBeCloseTo(0.000012);
  const unknown = await executeWithSavedProvider("openai", settings, request.instructions, request.input);
  expect(unknown.usage?.input).toBe(40);
  expect(requestCost({id: "two", ...unknown}, "openai")).toBeUndefined();
  const absent = await executeWithSavedProvider("openai", settings, request.instructions, request.input);
  expect(absent.usage).toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("retains usage for direct OpenAI and the actual receipt for Console without retrying", async () => {
  const openAI = vi.fn(async () => Response.json({usage: known, model: settings.model}, {status: 429}));
  vi.stubGlobal("fetch", openAI);
  expect(await respond("synthetic", request)).toMatchObject({status: "failed", usage: {input: 40, output: 10}});
  const consoleFetch = vi.fn(async () => Response.json({usage: {prompt_tokens: 12, completion_tokens: 4, cost: 0.002}}, {status: 503}));
  expect(await openCodeAdapter("console", consoleFetch)("synthetic", {...request, settings: {...settings, model: "kimi-k3"}}))
    .toMatchObject({status: "failed", usage: {input: 12, output: 4}, cost: {usd: 0.002, source: "provider"}});
  expect(consoleFetch).toHaveBeenCalledTimes(1);
});

it("passes cancellation to direct and saved transports without retrying", async () => {
  for (const invoke of [
    (signal: AbortSignal) => respond("synthetic", {...request, signal}),
    (signal: AbortSignal) => executeWithSavedProvider("openai", settings, request.instructions, request.input, undefined, signal),
  ]) {
    const controller = new AbortController();
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const fetcher = vi.fn((_url: string, options: RequestInit) => new Promise<Response>((_, reject) => {
      options.signal!.addEventListener("abort", () => reject(options.signal!.reason), {once: true});
      started();
    }));
    vi.stubGlobal("fetch", fetcher);
    const pending = invoke(controller.signal);
    await ready;
    controller.abort();
    expect(await pending).toMatchObject({status:"failed",error:"Request cancelled."});
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
});

it("counts a failed receipt and a subsequent retry once each after restoring the run", async () => {
  const { createRun, Engine } = await import("./experiment-execution");
  const { experimentCost } = await import("../shared/request-cost");
  const model = "gpt-5.6-luna";
  const expert = { ...settings, model, provider:"openai", id:"reviewer", name:"Reviewer", description:"", rolePrompt:"Review." };
  const run = createRun("Question", "", [expert], model);
  const fetcher = vi.fn()
    .mockImplementationOnce(() => Response.json({model:model,usage:{...known,input_tokens_details:{cache_write_tokens:0}}}, {status:502}))
    .mockImplementationOnce(() => Response.json({model:model,usage:{input_tokens:10,output_tokens:5,input_tokens_details:{cache_write_tokens:0}},
      status:"completed",output:[{type:"message",content:[{type:"output_text",text:"answer"}]}]}));
  vi.stubGlobal("fetch", fetcher);
  const credential = Object.assign(() => "", {saved: () => true});
  await new Engine(() => {}).execute(run, credential);
  const restored = JSON.parse(JSON.stringify(run));
  await new Engine(() => {}).execute(restored, credential, 0);
  expect(restored.results[0].attempts.map((attempt: {status: string}) => attempt.status)).toEqual(["failed","succeeded"]);
  expect(experimentCost(restored)).toMatchObject({known:2, missing:[]});
  expect(experimentCost(restored).amount).toBeCloseTo(0.000028);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
