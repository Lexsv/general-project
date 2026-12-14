import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ModelParametersEditor } from "./model-parameters-editor";
import { modelParameterDefinitions, modelParameterRowsProblem } from "../shared/model-parameters";
import { createProviderRegistry } from "../shared/provider-registry";
import { ollamaModel } from "../shared/ollama-protocol";
import { settings } from "../shared/openai-model-compat";

it("includes one collapsed reference with distinct provider and application defaults", () => {
  const registry = createProviderRegistry();
  const config = {...settings("gpt-5.6-terra"),provider:"openai"};
  const html = renderToStaticMarkup(<ModelParametersEditor registry={registry} settings={config} onChange={() => {}} />)
    .replace(/<style[^>]*>[^<]*<\/style>/g, "");
  expect(html).toMatch(/<details[^>]*>\s*<summary[^>]*>[\s\S]*?Available Parameters/);
  expect(html).not.toMatch(/<details[^>]*\sopen(?:[=>\s])/);
  expect(html.match(/<summary\b/g)).toHaveLength(1);
  expect(html).toContain('aria-label="Available Parameters"');
  for (const name of ["Parameter", "Type", "Default", "Required", "Description"]) expect(html).toContain('>'+name+'</th>');
  expect(html).toMatch(/<th[^>]*><code>reasoning_effort<\/code><\/th>/);
  expect(html).toMatch(/<td[^>]*>Enum<\/td>/);
  expect(html).toMatch(/<td[^>]*title="Model: medium · Application: low"[^>]*>medium<\/td>/);
  expect(html).toContain('title="16 to 128,000 accepted · Model maximum: 128,000"');
  expect(html).toMatch(/<a[^>]*href="https:\/\/developers\.openai\.com\/api\/reference\/resources\/responses\/methods\/create"[^>]*>Adjusts how much effort the model spends reasoning before answering\.<\/a>/);
  expect(html).toContain("Optional");
});

it("shows unknown defaults and only the selected model's verified options", async () => {
  const local = ollamaModel("fixture:small", {
    capabilities: ["completion", "thinking"],
    thinking: {values: [false, true]},
    model_info: {"general.architecture": "fixture", "fixture.context_length": 8192},
  });
  const registry = createProviderRegistry(undefined, {}, {ollamaDiscover: async () => [local]});
  await registry.get("ollama")!.discover!();
  const render = (model: string) => renderToStaticMarkup(<ModelParametersEditor registry={registry} settings={{provider:"ollama", model}} />);
  const html = render(local.id);
  expect(html).toContain("false, true");
  expect(html).toMatch(/<td[^>]*title="Model: Unknown"[^>]*>—<\/td>/);
  expect(html).toMatch(/<td[^>]*title="Model: Unknown · Published provider default: 0.8"[^>]*>0.8<\/td>/);
  for (const key of ["temperature", "top_p", "top_k", "num_ctx"]) expect(html).toContain('<code>'+key+'</code>');
  expect(html).toContain("https://docs.ollama.com/capabilities/thinking");
  expect(html).not.toContain('aria-label="Model parameters"');
  const unknown = render("missing");
  expect(unknown).toContain("No parameter overrides are available for this model.");
  expect(unknown).not.toContain("false, true");
});

it("leaves optional overrides omitted and validates duplicates and unsupported template entries", () => {
  const registry = createProviderRegistry();
  const definitions = modelParameterDefinitions(registry.get("openai"), "gpt-5.6-terra");
  const row = {id:"r",key:"reasoning_effort",value:"low",enabled:true};
  expect(modelParameterRowsProblem(definitions, [])).toBeUndefined();
  expect(modelParameterRowsProblem(definitions, [row, {...row,id:"r2"}])).toMatch(/Duplicate/);
  expect(modelParameterRowsProblem(definitions, [{...row,key:"temperature"}])).toMatch(/unavailable/);
  expect(modelParameterRowsProblem(definitions, [{...row,key:"temperature",enabled:false}])).toBeUndefined();
});

it("links to the embedding API without exposing generation overrides for dual-capability models", () => {
  const registry = createProviderRegistry();
  const html = renderToStaticMarkup(<ModelParametersEditor registry={registry} embedding
    settings={{provider:"openai", model:"gpt-5.6-terra"}} />);
  expect(html).toContain("https://developers.openai.com/api/reference/resources/embeddings/methods/create");
  expect(html).not.toContain("Reasoning effort");
  expect(html).not.toContain("Add parameter");
});

it("uses the native output key and keeps an empty row editable", async () => {
  const local = ollamaModel("fixture:small", {
    capabilities: ["completion"],
    model_info: {"general.architecture": "fixture", "fixture.context_length": 8192},
  });
  const registry = createProviderRegistry(undefined, {}, {ollamaDiscover: async () => [local]});
  await registry.get("ollama")!.discover!();
  const html = renderToStaticMarkup(<ModelParametersEditor registry={registry} onChange={() => {}} settings={{
    provider: "ollama", model: local.id, parameters: [
      {id: "output", key: "max_output_tokens", enabled: true, value: "128"},
      {id: "empty", key: "", enabled: false, value: ""},
    ],
  }} />);
  expect(html).toContain('<code>num_predict</code>');
  expect(html).toContain('aria-label="Parameter key for num_predict"');
  expect(html).toContain('aria-label="Parameter key for new parameter"');
  expect(html).toContain('value="num_predict"');
  expect(html).not.toContain('aria-label="Enable Maximum output tokens"');
});

it("rejects duplicate disabled keys and blocks protected or unsupported overrides", () => {
  const registry = createProviderRegistry();
  const definitions = modelParameterDefinitions(registry.get("openai"), "gpt-5.6-terra");
  const row = {id: "a", key: "top_logprobs", value: "5", enabled: false};
  expect(modelParameterRowsProblem(definitions, [row, {...row, id: "b"}])).toMatch(/Duplicate parameter/);
  expect(modelParameterRowsProblem(definitions, [{...row, enabled: true}])).toBeUndefined();
  expect(modelParameterRowsProblem(definitions, [{...row, enabled: true, value: '"5"'}])).toMatch(/Invalid value/);
  expect(modelParameterRowsProblem(definitions, [{...row, enabled: true, key: "api_key"}])).toMatch(/managed by the application/);
  expect(modelParameterRowsProblem(definitions, [{...row, enabled: true, key: "unknown_custom_key"}])).toMatch(/unavailable/);
});

it("uses the same value length limit when decoding and validating stored rows", async () => {
  const { maxModelParameterValueLength, readParameterRows } = await import("../shared/api-parameters");
  const definition = modelParameterDefinitions(createProviderRegistry().get("openai"), "gpt-5.6-terra");
  const row = {id:"limit",enabled:false,key:"top_logprobs",value:""};
  for (const size of [maxModelParameterValueLength - 1, maxModelParameterValueLength]) {
    const rows = [{...row, value: "x".repeat(size)}];
    expect(readParameterRows(rows)).toEqual(rows);
    expect(modelParameterRowsProblem(definition, rows)).toBeUndefined();
  }
  const overLimit = [{ ...row, value: "x".repeat(maxModelParameterValueLength + 1) }];
  expect(readParameterRows(overLimit)).toBeUndefined();
  expect(modelParameterRowsProblem(definition, overLimit)).toMatch(/exceeds/);
});
