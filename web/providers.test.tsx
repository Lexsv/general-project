import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material";
import { Providers } from "./providers";
import { ProviderModelTable } from "./provider-model-table";
import { createProviderRegistry } from "../shared/provider-registry";
import { ParameterEditor } from "./parameter-editor";
import { parameterPayload } from "../shared/api-parameters";
import { credentials, configuredProviderProblem, type SavedCredentialStatus } from "./saved-credentials";
import { theme } from "../shared/theme";

describe("provider settings", () => {
  it("renders and counts only profiled account models across catalog refreshes", async () => {
    const accountIds = ["gpt-6-astra", "gpt-5.6-terra", "unprofiled"];
    const registry = createProviderRegistry(undefined, {}, { catalogFetch: vi.fn()
      .mockResolvedValueOnce(Response.json({ ids: accountIds }))
      .mockResolvedValueOnce(Response.json({ ids: ["unprofiled"] })) });
    const provider = registry.get("openai")!;
    const render = () => renderToStaticMarkup(<Providers registry={registry} model="gpt-5.6-terra" />);
    await provider.discover!();
    expect(provider.catalog()).toEqual(accountIds);
    const mixed = render();
    expect(mixed).toContain("Models (2)");
    expect(mixed).toContain('aria-label="Configure model gpt-6-astra"');
    expect(mixed).toContain('aria-label="Configure model gpt-5.6-terra"');
    expect(mixed).not.toContain("unprofiled");
    await provider.discover!();
    const empty = render();
    expect(empty).toContain("Models (0)");
    expect(empty).toContain("No models with supported execution profiles.");
    expect(empty).toContain(">gpt-5.6-terra</dd>");
    expect(empty).not.toContain('aria-label="Configure model');
  });

  it("hides inactive Go while showing the remaining provider cards", () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    const snapshot = vi.spyOn(credentials, "getSnapshot").mockReturnValue({
      openai: { saved: true, verification: "verified" }, "opencode-console": { saved: true, verification: "unchecked" }
    });
    const html = renderToStaticMarkup(
      <ThemeProvider theme={theme}>
        <Providers
          model="test-model"
          openAISettings={<span>OpenAI settings</span>}
        />
      </ThemeProvider>,
    );
    expect(html).toContain("OpenAI");
    expect(html).not.toContain(">Default<");
    expect(html).toContain("Verified");
    expect(html).toContain("test-model");
    expect(html).not.toContain("Add Provider");
    expect(html).toContain('aria-label="Open OpenAI settings"');
    expect(html).not.toContain(">Connection Settings<");
    expect(html).toContain("OpenCode");
    expect(html).not.toContain("Google Gemini");
    expect(html).toContain("OpenCode Console");
    expect(html).not.toContain("OpenCode Go");
    expect(html).toContain("OpenAI: Verified");
    for (const match of html.matchAll(/role="status"[^>]*>(.*?)<\/span>/gs)) expect(match[1]).not.toContain("MuiChip");
    expect(html).toContain("Not verified");
    expect(html).toContain("Forget all cloud keys");
    expect(html).not.toContain("Remember on this Mac");
    expect(fetcher).not.toHaveBeenCalled();
    expect(html.match(/aria-label="OpenAI: Verified"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="OpenCode Console: Not verified"');
    snapshot.mockRestore();
    fetcher.mockRestore();
  });
  it("renders one default-model indicator and aligned settings actions for every model", () => {
    const ids = ["gpt-5.6-terra", "gpt-5.6-luna", "gpt-6.1-sol"];
    const html = renderToStaticMarkup(
      <ThemeProvider theme={theme}>
        <ProviderModelTable ids={ids} provider="openai" selectedModel={ids[1]}
          view="models" registry={createProviderRegistry()} onConfigure={vi.fn()} />
      </ThemeProvider>,
    );
    const rows = Array.from(html.matchAll(/<tr\b[^>]*>(.*?)<\/tr>/gs), ([, row]) => row).slice(1);
    expect(html).toContain(">Options<");
    expect(rows).toHaveLength(ids.length);
    rows.forEach((row, index) => {
      expect(row).toContain(`aria-label="Configure model ${ids[index]}"`);
      expect(row.includes("<title>Default model</title>")).toBe(index === 1);
    });
    expect(html).toContain("grid-template-columns:28px 32px");
    expect(html).toContain("grid-column:2");
    expect(html).not.toContain(">Configure<");
    expect(html).not.toContain(">Selected<");
  });

  it("reuses the parameter editor and excludes disabled values from request payloads", () => {
    const parameters = [
      { id: "a", enabled: true, key: "temperature", value: "0.7" },
      { id: "b", enabled: false, key: "other", value: "true" },
    ];
    const html = renderToStaticMarkup(
      <ThemeProvider theme={theme}>
        <ParameterEditor parameters={parameters} onChange={() => {}} />
      </ThemeProvider>,
    );
    expect(html).toContain("temperature");
    expect(html).toContain("other");
    expect(parameterPayload(parameters)).toEqual({ temperature: 0.7 });
  });
});

it.each<[SavedCredentialStatus, boolean]>([
  [{ saved: false, verification: "not-authorized" }, false],
  [{ saved: false, verification: "unchecked", presencePending: true }, false],
  [{ saved: true, verification: "unchecked" }, false],
  [{ saved: true, verification: "checking" }, false],
  [{ saved: true, verification: "verified" }, false],
  [{ saved: true, verification: "retryable", reason: "network-or-store" }, true],
  [{ saved: true, verification: "retryable", removalFailed: true }, false],
  [{ saved: true, verification: "not-authorized" }, true],
  [{ saved: true, verification: "retryable", reason: "http-503" }, true],
  [{ saved: true, verification: "retryable", reason: "permission" }, true],
  [{ saved: true, verification: "retryable", reason: "timeout" }, true],
  [{ saved: true, verification: "retryable", reason: "rate-limit" }, true],
])("classifies the Providers navigation indicator for %j", (status, expected) => {
  expect(configuredProviderProblem(status)).toBe(expected);
});

it("does not restore a removed provider from legacy credential status", () => {
  const snapshot = vi.spyOn(credentials, "getSnapshot").mockReturnValue({
    ["opencode-go" as string]: { saved: true, verification: "retryable", reason: "permission" }
  });
  try {
    expect(renderToStaticMarkup(<Providers model="fixture" />)).not.toContain('OpenCode Go');
  } finally {
    snapshot.mockRestore();
  }
});

it.each<[SavedCredentialStatus, boolean]>([
  [{saved:false, verification:"unchecked"}, true],
  [{saved:true, verification:"unchecked"}, false],
  [{saved:true, verification:"not-authorized"}, false],
  [{saved:true, verification:"retryable"}, false],
  [{saved:true, verification:"verified"}, false],
  [{saved:true, verification:"checking"}, true],
])("puts the saved-key refresh action and tabs in the provider detail card for %j", (status, disabled) => {
  const snapshot = vi.spyOn(credentials, "getSnapshot").mockReturnValue({openai:status});
  try {
    const html = renderToStaticMarkup(<Providers model="fixture-model" />);
    const refresh = html.match(/<button[^>]*aria-label="Refresh OpenAI models"[^>]*>/)?.[0];
    expect(refresh).toBeDefined();
    expect(refresh?.includes("disabled=")).toBe(disabled);
    expect(html).not.toContain(">Verify</button>");
    const positions = ['Current model', 'API endpoint', 'aria-label="Provider details"', 'id="provider-detail"'].map(text => html.indexOf(text));
    expect(positions.every(pos => pos >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a,b)=>a-b));
  } finally { snapshot.mockRestore(); }
});
it('uses the same unique model identities for Models and Pricing with explicit types only in Models',()=>{
 const registry=createProviderRegistry(),ids=['gpt-5.6-terra','text-embedding-3-small','gpt-5.6-terra'];
 const render=(view:'models'|'pricing')=>renderToStaticMarkup(<ThemeProvider theme={theme}><ProviderModelTable ids={ids} provider="openai" selectedModel="gpt-5.6-terra" view={view} registry={registry} onConfigure={()=>{}}/></ThemeProvider>);
 const models=render('models'),pricing=render('pricing');
 for(const html of [models,pricing]){const rows=Array.from(html.matchAll(/<tr\b[^>]*>(.*?)<\/tr>/gs),([,row])=>row).slice(1);expect(rows).toHaveLength(2);expect(rows.filter(r=>r.includes('gpt-5.6-terra'))).toHaveLength(1);expect(rows.filter(r=>r.includes('text-embedding-3-small'))).toHaveLength(1);}
 expect(models).toContain('>Type<');expect(models).toContain('>Conversational<');expect(models).toContain('>Embedding<');expect(models).not.toContain('>Structured output<');
 expect(pricing).not.toContain('>Type<');expect(pricing).not.toContain('>Conversational<');expect(pricing).not.toContain('>Embedding<');
});
it('does not draw misleading pricing bars for unavailable rates',()=>{
 const html=renderToStaticMarkup(<ProviderModelTable ids={['unknown-model']} provider="openai" selectedModel="" view="pricing" registry={createProviderRegistry()} onConfigure={()=>{}}/>);
 expect(html.match(/Unavailable/g)?.length).toBe(3);expect(html).not.toContain('role="progressbar"');expect(html).toContain('Pricing source for unknown-model');
});


it("does not restore removed connections from historical custom-provider storage", () => {
  vi.stubGlobal("sessionStorage", {getItem:()=>JSON.stringify([{id:"opencode-go",name:"OpenCode Go",endpoint:"https://example.test",models:[]}])});
  try {
    const markup=renderToStaticMarkup(<Providers model="fixture" />);
    expect(markup).toContain("Connections (3)");
    expect(markup).not.toContain("OpenCode Go");
  } finally {vi.unstubAllGlobals();}
});

import { canSaveOllama, OllamaSettings } from "./ollama-connection";
import { ollamaModel, type OllamaConnection } from "../shared/ollama-protocol";
import { aiAssignmentProblem } from "../shared/ai-configuration-capabilities";

it("allows saving an edited Ollama URL before model selection and guards invalid drafts", () => {
  const edit: OllamaConnection = {
    type: "ollama", name: "Local", enabled: true, model: "", revision: 1,
    baseUrl: "http://inference.local:8100/", timeoutMs: 30000,
    authentication: "network", hasCredential: false,
  };
  expect(canSaveOllama(edit, "")).toBe(true);
  for (const baseUrl of ["", "not a url", "http://local/api", "http://local?x", "https://ollama.com"])
    expect(canSaveOllama({ ...edit, baseUrl }, "")).toBe(false);
  expect(canSaveOllama({ ...edit, timeoutMs: 0 }, "")).toBe(false);
  expect(canSaveOllama({ ...edit, authentication: "bearer" }, "")).toBe(false);
});

it("clears a previous catalog when no approved Ollama URL is configured", async () => {
  const config = {baseUrl:"https://old.invalid", enabled:true, revision:0};
  const fetcher = vi.fn<typeof fetch>(async path => Response.json(String(path).endsWith("/config") ?
    config : {baseUrl:config.baseUrl,models:[ollamaModel("fixture:test",{capabilities:["completion"]})]}));
  const registry = createProviderRegistry(undefined, {}, {catalogFetch:fetcher,catalogStorage:()=>undefined});
  const provider = registry.get("ollama")!;
  await provider.discover!();
  expect(provider.catalog()).toEqual(["fixture:test"]);
  config.baseUrl = "";
  await provider.discover!();
  expect(provider.catalog()).toEqual([]);
  expect(provider.baseUrl?.()).toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(renderToStaticMarkup(<Providers model="" registry={registry}/>)).toContain("Add Ollama connection");
});

it("renders editable private Ollama settings and preserves the server proxy endpoint across changes",async()=>{
  const data:OllamaConnection={type:"ollama",name:"Private inference",enabled:true,model:"fixture:test",baseUrl:"https://private.invalid",timeoutMs:90000,authentication:"network",hasCredential:false,revision:0};
  const model=ollamaModel(data.model,{capabilities:["completion","tools"],model_info:{"general.architecture":"test","test.context_length":32768}});
  const config=renderToStaticMarkup(<OllamaSettings data={data} busy={false} models={[model]} change={()=>{}}/>);
  for(const label of ["Provider name","Provider type","API base URL","Authentication","Preferred model","Request timeout","Enabled","fixture:test"]) expect(config).toContain(label);
  const fetcher=vi.fn<typeof fetch>(async path=>Response.json(String(path).endsWith("/config")?data:{baseUrl:data.baseUrl,models:[model]}));
  const registry=createProviderRegistry(undefined,{}, {catalogFetch:fetcher,catalogStorage:()=>undefined});
  const provider=registry.get("ollama")!;
  await provider.discover!();
  expect(registry.endpointFor("ollama")).toBe("/api/providers/ollama/request");
  expect(registry.displayName("ollama")).toBe(data.name);
  expect(provider.connection?.()?.model).toBe(data.model);
  expect(aiAssignmentProblem(registry,"managerChat",{providerId:"ollama",modelId:data.model})).toBeUndefined();
  expect(renderToStaticMarkup(<Providers model="" registry={registry}/>)).toContain("Add Ollama connection");
  data.enabled=false;data.revision++;
  provider.onEndpointChanged?.();
  await provider.discover!();
  expect(registry.modelOptionsFor("ollama")).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(3);
  const disabled=renderToStaticMarkup(<Providers model="" registry={registry}/>);
  expect(disabled).toContain("Disabled");
  expect(disabled).not.toContain("Add Ollama connection");
});
