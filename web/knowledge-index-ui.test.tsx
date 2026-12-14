import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { IndexPanel, IndexResults } from "./knowledge-index-panel";
import { createProviderRegistry } from "../shared/provider-registry";
import {
  collections,
  defaultEmbeddingModel,
  embeddingModels,
  embeddingPricing,
  isEmbeddingModel,
  ollamaEmbeddingKey,
} from "../shared/embedding-config";
describe("independent embedding configuration", () => {
  it("separates known capabilities and input tariffs from conversational selectors", () => {
    const r = createProviderRegistry();
    for (const m of Object.keys(embeddingModels)) {
      expect(r.modelKinds("openai", m)).toEqual(["embedding"]);
      expect(r.modelOptionsFor("openai")).not.toContain(m);
    }
    expect(r.get("openai")?.embeddingCatalog?.()).toContain(
      defaultEmbeddingModel,
    );
    expect(isEmbeddingModel("gpt-4o")).toBe(false);
    expect(
      embeddingPricing("openai", defaultEmbeddingModel)?.inputPerMillion,
    ).toBe(0.02);
    expect(embeddingPricing("custom", defaultEmbeddingModel)).toBeUndefined();
  });
  it("starts with a disabled paid action and independent verification", () => {
    const html = renderToStaticMarkup(
      <IndexPanel
        strategy="Fixed Size"
        batches={[]}
        docIds={[]}
        comparison={false}
      />,
    );
    expect(html).toContain("Verify embedding connection");
    expect(html).toContain("Embedding provider");
    expect(html).toContain("Embedding model");
    for (const label of [
      "Generate Embeddings",
      "Technical maintenance",
      "Test embedding generation",
      "Discover models",
      "Reconcile stored indexes",
      "Retry confirmed cleanup",
      "Chunk approval required.",
    ])
      expect(html).not.toContain(label);
    expect(html).not.toContain(collections["Fixed Size"]);
    expect(html).toMatch(/<button[^>]+disabled[^>]*>Generate<\/button>/);
    expect(html).toContain("MuiButton-fullWidth");
  });
  it("renders both logical collections in the existing comparison", () => {
    const html = renderToStaticMarkup(
      <IndexPanel strategy="Fixed Size" batches={[]} docIds={[]} comparison />,
    );
    for (const name of Object.values(collections)) expect(html).toContain(name);
    expect(html).toContain("Reported input tokens");
    expect(html).toContain("Not Indexed");
  });
  it("displays the assigned local provider and native model name in Chunks", () => {
    const model = ollamaEmbeddingKey("nomic-embed-text:latest", 768);
    const html = renderToStaticMarkup(<IndexPanel strategy="Fixed Size" batches={[]} docIds={[]} comparison={false} selectedModel={model} systemAssigned />);
    expect(html).toContain(">Ollama</div>");
    expect(html).toContain(">nomic-embed-text:latest</div>");
    expect(html).not.toContain(">OpenAI</div>");
  });
  it("distinguishes unverifiable usage and incomplete uploads from success", () => {
    const html = renderToStaticMarkup(
      <IndexResults
        jobs={[
          {
            id: "x",
            document_id: "d",
            batch_id: "b",
            strategy: "Fixed Size",
            model: defaultEmbeddingModel,
            dimensions: 1536,
            collection: collections["Fixed Size"],
            status: "Partially Indexed",
            expected: 2,
            verified: 1,
            uploaded: 1,
            requests: 1,
            generated: 2,
            reused: 0,
            tokens: null,
            cost: null,
            duration_ms: 15,
            averageMs: 4,
            error: "Retry required",
            indexed_at: null,
            cleanup: 0,
          },
        ]}
      />,
    );
    for (const text of [
      "Partially Indexed",
      "1/2 verified",
      "Unavailable",
      "Retry required",
    ])
      expect(html).toContain(text);
  });
});
