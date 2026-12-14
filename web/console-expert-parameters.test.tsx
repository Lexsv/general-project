import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelParametersEditor } from "./model-parameters-editor";
import { modelParameterDefinitions } from "../shared/model-parameters";
import { parameterPayload } from "../shared/api-parameters";
import { openCodeAdapter } from "../shared/opencode-adapter";
import { duplicateExpert } from "./duplicate-expert";
import { createProviderRegistry } from "../shared/provider-registry";
import { createRun } from "./engine";
import { settings } from "../shared/openai-model-compat";

afterEach(() => vi.unstubAllGlobals());
const fixtureRows = () => [
  {id:"effort",key:"reasoning_effort",value:"medium",enabled:false},
  {id:"temperature",key:"temperature",value:"1.0",enabled:false},
];
describe("Console model parameter table", () => {
  it("uses discovered model metadata and preserves disabled saved rows", async () => {
    const registry = createProviderRegistry(undefined, {}, {catalogFetch:async()=>Response.json({
      data:[{id:"kimi-k3",limit:{output:1000},capabilities:{
        temperature:true,top_p:false,reasoning:{supported:true,levels:["low","medium"]},
      }}],
    })});
    const provider = registry.get("opencode-console")!;
    await provider.discover!();
    expect(modelParameterDefinitions(provider,"kimi-k3").map(row=>row.key))
      .toEqual(["reasoning_effort","temperature","max_output_tokens"]);
    const rows=fixtureRows();
    const markup=renderToStaticMarkup(<ModelParametersEditor registry={registry}
      settings={{provider:provider.id,model:"kimi-k3",maxTokens:100,parameters:rows}} onChange={() => {}} />);
    expect(markup).toContain('aria-label="Enable reasoning_effort"');
    expect(markup).toContain('aria-label="Delete temperature"');
    expect(parameterPayload(rows)).toEqual({});
  });
  it("maps supported effort to Responses reasoning and omits disabled temperature", async () => {
    const rows = fixtureRows(); rows[0].enabled = true;
    const fetcher = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ model: "gpt-5.6-terra", status: "completed", output: [{ content: [{ type: "output_text", text: "ok" }] }] }) });
    await openCodeAdapter("console", fetcher)("dummy", { settings: { model: "gpt-5.6-terra", maxTokens: 100, parameters: rows }, instructions: "", input: "" });
    const body = JSON.parse(fetcher.mock.calls[0][1].body);
    expect(body.reasoning).toEqual({ effort: "medium" }); expect(body).not.toHaveProperty("reasoning_effort"); expect(body).not.toHaveProperty("temperature");
  });
  it("forwards experimental parameters and shows provider rejection", async () => {
    const rows = fixtureRows(); rows[0].enabled = true; rows[1].enabled = true; rows[1].value = "2.1";
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { message: "unsupported temperature" } }), { status: 400 }));
    const result = await openCodeAdapter("console", fetcher)("dummy", { settings: { model: "kimi-k3", maxTokens: 100, parameters: rows }, instructions: "", input: "" });
    expect(result.status).toBe("failed"); expect(result.error).toContain("unsupported temperature"); expect(result.error).toContain("400");
    expect(fetcher).toHaveBeenCalledOnce();
    const body = JSON.parse(fetcher.mock.calls[0][1].body);
    expect(body.model).toBe("kimi-k3"); expect(body.reasoning_effort).toBe("medium"); expect(body.temperature).toBe(2.1);
  });
  it("preserves enabled states and independent values in copies and frozen run snapshots", async () => {
    const rows = fixtureRows(); rows[0].enabled = true;
    const expert = { id: "expert", name: "A", description: "D", rolePrompt: "R", provider: "opencode-console", model: "gpt-5.6-terra", maxTokens: 100, parameters: rows };
    const duplicate = duplicateExpert([expert], expert.id)[1];
    expect(duplicate.parameters).toEqual(rows); expect(duplicate.parameters).not.toBe(rows);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ id: expert.model, limit: { output: 1000 }, capabilities: { structured_output: true, reasoning: { supported: true, levels: ["medium","high"] } } }] }), { status: 200 })));
    const registry = createProviderRegistry(); await registry.get("opencode-console")!.discover!();
    const evaluator = settings("gpt-5.6-terra");
    const run = createRun("Question", "", [expert], evaluator.model, "openai", registry, evaluator, "current-v1");
    rows[0].value = "high"; rows[1].enabled = true;
    expect(run.snapshot.experts[0].parameters?.[0]).toMatchObject({ value: "medium", enabled: true });
    expect(run.snapshot.experts[0].parameters?.[1]).toMatchObject({ value: "1.0", enabled: false });
  });
});
