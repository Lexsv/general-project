import { describe, expect, it, vi } from "vitest";
import { ProviderRegistry } from "../shared/provider-registry";
import { generateWithProvider, generationReadiness, validateExperts } from "./generation";
import { adjacentExpert } from "./interaction-safety";
import type { Adapter } from "../shared/openai";

const ok = { status: "succeeded" as const, text: "{}", ms: 1 };
function setup(id: string, execute: Adapter, structuredOutput = true) {
  return {
    id,
    catalog: () => ["same-model"],
    capabilities: () => ({
      structuredOutput,
      maxOutputTokens: 1000,
      supportedParameters: { temperature: true },
    }),
    validate: () => undefined,
    execute,
  };
}
describe("provider-aware generation", () => {
  it('explains missing credentials, default model, and structured output separately', () => {
    const registry = new ProviderRegistry([setup('openai', vi.fn(), false)]);
    expect(generationReadiness(registry,{provider:'openai',model:'',maxTokens:100},false)).toMatch(/Connect and verify/);
    expect(generationReadiness(registry,{provider:'openai',model:'',maxTokens:100},true)).toMatch(/default model/);
    expect(generationReadiness(registry,{provider:'openai',model:'m',maxTokens:100},true)).toMatch(/Structured Output/);
  });
  it.each(['openai','opencode-console'])('uses the saved-credential proxy for %s without reading a temporary key', async id => {
    const registry = new ProviderRegistry([setup(id, vi.fn())]);
    const expected = JSON.stringify({experts:[{name:'Example',roleLabel:'Reviewer',description:'Checks',rolePrompt:'Review'}]});
    const payload = id === 'openai' ? {output:[{type:'message',content:[{type:'output_text',text:expected}]}]} : {choices:[{message:{content:expected}}]};
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload),{status:200}));
    vi.stubGlobal('fetch',fetcher);
    try {
      const getKey = vi.fn();
      const result = await generateWithProvider(registry,{provider:id,model:'same-model',maxTokens:100},getKey,'one reviewer',false,true);
      expect(result).toMatchObject({status:'succeeded',text:expected});
      expect(getKey).not.toHaveBeenCalled();
      expect(fetcher.mock.calls[0][0]).toBe(`/api/credentials/${id}/request`);
      expect(JSON.stringify(JSON.parse(fetcher.mock.calls[0][1].body))).toContain('json_schema');
    } finally {vi.unstubAllGlobals();}
  });
  it("routes OpenAI and OpenCode to separate adapters and credentials with their settings", async () => {
    const openai = vi.fn().mockResolvedValue(ok),
      console = vi.fn().mockResolvedValue(ok);
    const registry = new ProviderRegistry([
      setup("openai", openai),
      setup("opencode-console", console),
    ]);
    const credentials = (id: string) =>
      ({
        openai: "oa-dummy",
        "opencode-console": "console-dummy",
      })[id] ?? "";
    const parameters = [
      { id: "1", enabled: true, key: "temperature", value: "0.7" },
    ];
    await generateWithProvider(
      registry,
      { provider: "openai", model: "same-model", maxTokens: 100, parameters },
      credentials,
      "team",
      false,
    );
    await generateWithProvider(
      registry,
      {
        provider: "opencode-console",
        model: "same-model",
        maxTokens: 100,
        parameters,
      },
      credentials,
      "team",
      false,
    );
    await generateWithProvider(
      registry,
      {
        provider: "opencode-console",
        model: "same-model",
        maxTokens: 100,
        parameters,
      },
      credentials,
      "team",
      true,
    );
    expect(openai.mock.calls[0][0]).toBe("oa-dummy");
    expect(console.mock.calls[0][0]).toBe("console-dummy");
    expect(console).toHaveBeenCalledTimes(2);
    expect(console.mock.calls[1][1].settings).toEqual({
      provider: "opencode-console",
      model: "same-model",
      maxTokens: 100,
      parameters,
    });
  });
  it("rejects unknown providers and unsupported structured output before accessing credentials", async () => {
    const execute = vi.fn().mockResolvedValue(ok),
      credentials = vi.fn().mockReturnValue("dummy");
    const registry = new ProviderRegistry([
      setup("opencode-console", execute, false),
    ]);
    await expect(
      generateWithProvider(
        registry,
        { provider: "unknown", model: "m", maxTokens: 100 },
        credentials,
        "",
        false,
      ),
    ).rejects.toThrow(/Unsupported/);
    await expect(
      generateWithProvider(
        registry,
        { provider: "opencode-console", model: "m", maxTokens: 100 },
        credentials,
        "",
        false,
      ),
    ).rejects.toThrow(/Structured/);
    expect(credentials).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
});

it("preserves a custom generated expert configuration without OpenAI defaults", async () => {
  const { validateExperts } = await import("./generation");
  const config = {
    provider: "custom",
    model: "same-model",
    maxTokens: 123,
    parameters: [{ id: "p", enabled: true, key: "top_p", value: "0.4" }],
  };
  const result = validateExperts(
    JSON.stringify({
      experts: [
        { name: "A", roleLabel: "Role", description: "D", rolePrompt: "P" },
      ],
    }),
    true,
    config,
  )[0];
  expect(result.provider).toBe("custom");
  expect(result.model).toBe("same-model");
  expect(result.reasoning).toBeUndefined();
  expect(result.parameters).toEqual([]);
  expect(result.parameters).not.toBe(config.parameters);
});

it.each([
  ["Create a philosopher", ["Philosopher"]],
  ["Create two agents: a mathematician and a philosopher", ["Mathematician", "Philosopher"]],
] as const)("accepts the Architect's response to %s in one-or-many mode", async (input, names) => {
  const execute = vi.fn().mockResolvedValue({
    ...ok,
    text: JSON.stringify({ experts: names.map((name) => ({
      name, roleLabel: name, description: "Specialist", rolePrompt: "Answer in character.",
    })) }),
  });
  const config = { provider: "openai", model: "same-model", maxTokens: 100 };
  const registry = new ProviderRegistry([setup("openai", execute)]);
  const result = await generateWithProvider(registry, config, () => "fixture", input, false);
  expect(execute).toHaveBeenCalledOnce();
  expect(execute.mock.calls[0][1]).toMatchObject({
    input,
    instructions: expect.stringContaining("Use the requested count when specified."),
  });
  const agents = validateExperts(result.text, false, config);
  expect(agents.map((agent) => agent.name)).toEqual(names);
  expect(new Set(agents.map((agent) => agent.id)).size).toBe(names.length);
});

it("finds the next or previous agent by ID when deleting the selection", () => {
  const agents = validateExperts(JSON.stringify({ experts: ["A", "B", "C"].map((name) => ({
    name, roleLabel: name, description: "Specialist", rolePrompt: "Answer in character.",
  })) }));
  expect(adjacentExpert(agents, agents[1].id)).toBe(agents[2]);
  expect(adjacentExpert(agents, agents[2].id)).toBe(agents[1]);
  expect(adjacentExpert([agents[0]], agents[0].id)).toBeNull();
});
