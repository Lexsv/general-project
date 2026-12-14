import { it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AnswerContent, KnowledgeAnswer } from "./knowledge-base-answer";
import { createProviderRegistry } from "../shared/provider-registry";
it("shows retrieval settings with structured retrieval selected and no generated answer", () => {
  const html = renderToStaticMarkup(
    <KnowledgeAnswer
      registry={createProviderRegistry()}
      defaultModel="gpt-5.6-luna"

    />,
  );
  for (const s of [
    "Enable RAG",
    "Structure-based",
    "Top K",
    "Open Model Settings",
    "Similarity threshold",
    "Submit a question",
  ])
    expect(html).toContain(s);
  expect(html).not.toContain("Conversational provider");
  expect(html).not.toContain('aria-labelledby="rag-model-settings-title"');
});
it("announces work in progress and renders an explicit backend failure as escaped text", () => {
  expect(renderToStaticMarkup(<AnswerContent busy result={null} />)).toContain(
    "Processing question",
  );
  const html = renderToStaticMarkup(
    <AnswerContent
      busy={false}
      result={{ error: "Qdrant unavailable <retry>", sources: [] }}
    />,
  );
  expect(html).toContain("Qdrant unavailable &lt;retry&gt;");
  expect(html).toContain('role="alert"');
});
