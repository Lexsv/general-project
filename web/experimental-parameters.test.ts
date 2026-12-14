import { afterEach, describe, expect, it, vi } from "vitest";
import { createRun, Engine } from "./engine";
import { createProviderRegistry } from "../shared/provider-registry";
import { settings } from "../shared/openai-model-compat";
import { parameterSupport } from "../shared/provider-registry";

afterEach(() => vi.unstubAllGlobals());
describe("experimental OpenAI parameters", () => {
  it("rejects unconfirmed sampling and invalid reasoning before dispatch", () => {
    const registry=createProviderRegistry();
    const config=settings("gpt-5.6-terra");
    const expert={...config,reasoning:undefined,id:"x",name:"X",description:"D",rolePrompt:"R",parameters:[
      {id:"t",enabled:true,key:"temperature",value:"0.7"},
    ]};
    const run=()=>createRun("Question","",[expert],config.model,"openai",registry,config,"current-v1");
    expect(run).toThrow(/temperature/);
    expert.parameters=[{id:"r",enabled:true,key:"reasoning_effort",value:"experimental"}];
    expect(run).toThrow(/Reasoning effort/);
    expert.parameters[0].enabled=false;
    expect(run().snapshot.experts[0].parameters).toEqual(expert.parameters);
    expect(parameterSupport(registry.capabilitiesFor("openai",config.model)?.supportedParameters,"temperature")).toBe("unknown");
  });
  it("sends supported reasoning and output limit and omits disabled sampling", async () => {
    const fetcher=vi.fn().mockResolvedValue(Response.json({status:"completed",output:[{content:[{type:"output_text",text:"ok"}]}]}));
    vi.stubGlobal("fetch",fetcher);
    const registry=createProviderRegistry();
    const config=settings("gpt-5.6-terra");
    const expert={...config,reasoning:undefined,id:"x",name:"X",description:"D",rolePrompt:"R",parameters:[
      {id:"r",enabled:true,key:"reasoning_effort",value:"high"},
      {id:"m",enabled:true,key:"max_output_tokens",value:"512"},
      {id:"t",enabled:false,key:"temperature",value:"0.7"},
    ]};
    const run=createRun("Question","",[expert],config.model,"openai",registry,config,"current-v1");
    await new Engine(() => {}, registry).execute(run, () => "dummy");
    const body=JSON.parse(fetcher.mock.calls[0][1].body);
    expect(body).toMatchObject({reasoning:{effort:"high"},max_output_tokens:512});
    expect(body).not.toHaveProperty("temperature");
    expect(run.snapshot.experts[0].parameters).toEqual(expert.parameters);
  });
  it("omits a disabled output override through the saved OpenAI proxy", async () => {
    const { executeWithSavedProvider } = await import("./saved-provider-execution");
    const fetcher = vi.fn().mockResolvedValue(Response.json({status:"completed",output:[{content:[{type:"output_text",text:"ok"}]}]}));
    vi.stubGlobal("fetch",fetcher);
    const legacy = { ...settings("gpt-5.6-terra"), reasoning:undefined };
    await executeWithSavedProvider("openai", { ...legacy, parameters:[
      {id:"m",enabled:false,key:"max_output_tokens",value:"512"},
    ] }, "Instructions", "Question");
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).not.toHaveProperty("max_output_tokens");
    await executeWithSavedProvider("openai", legacy, "Instructions", "Question");
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toHaveProperty("max_output_tokens",legacy.maxTokens);
  });
});

it("hides unspecified reasoning when the adapter omits it despite a catalog default", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "completed",
          output: [{ content: [{ type: "output_text", text: "ok" }] }],
        }),
        { status: 200 },
      ),
    );
  vi.stubGlobal("fetch", fetcher);
  const registry = createProviderRegistry();
  const config = { ...settings("gpt-5.6-terra"), reasoning: undefined };
  const expert = {
    ...config,
    id: "x",
    name: "x",
    description: "d",
    rolePrompt: "r",
  };
  const run = createRun(
    "q",
    "",
    [expert],
    config.model,
    "openai",
    registry,
    config,
    "current-v1",
  );
  await new Engine(() => {}, registry).execute(run, () => "dummy");
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).not.toHaveProperty(
    "reasoning",
  );
  expect(run.snapshot.experts[0].reasoning).toBeUndefined();
});
