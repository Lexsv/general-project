import { it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSessionServer } from "../tests/admin-server.mjs";
// Isolated backend fixture is an untyped JavaScript module.
// @ts-expect-error The server module has no TypeScript declaration.
import { createQueryHistory } from "../backend/knowledge-query-history.mjs";
import {
  ComparisonBars,
  EMPTY_FILTERS,
  historyParams,
} from "./knowledge-statistics";
it("uses the same filters for overview, history, comparison and CSV against an isolated backend", async () => {
  const directory = await mkdtemp(join(tmpdir(), "statistics-ui-")),
    path = join(directory, "db.sqlite");
  const server = createSessionServer(path, {
    schedulerOptions: { pollMs: 2147483647 },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const db = new DatabaseSync(path),
      history = createQueryHistory(db);
    for (const [strategy, question] of [
      ["Fixed Size", "Synthetic target"],
      ["Structure-based", "Synthetic target"],
      ["Fixed Size", "Other question"],
    ]) {
      const id = history.begin({
        question,
        provider: "openai",
        model: "test",
        enabled: true,
        strategy,
        topK: 5,
        threshold: null,
      });
      history.finish(id, {
        answer: "Synthetic answer",
        sources: [],
        stats: {
          enabled: true,
          retrieved: 2,
          contextIncluded: 1,
          inputTokens: 5,
          outputTokens: 2,
          llmMs: 1,
          totalMs: 5,
          selectedDocuments: [{ id: "doc" }],
          generationParameters: { maxOutputTokens: 10 },
          indexRevision: [{ document_id: "doc", source_hash: "hash" }],
          embeddingModel: "text-embedding-3-small",
        },
      });
    }
    db.close();
    const address = server.address();
    if (!address || typeof address === "string")
      throw Error("Isolated server has no TCP address.");
    const base = `http://127.0.0.1:${address.port}/api/knowledge/query-history`,
      q = historyParams({
        ...EMPTY_FILTERS,
        search: "target",
        documentId: "doc",
      }).toString(),
      headers = { "X-Day18-UI": "knowledge" };
    const [overview, list, matches, csv] = await Promise.all(
      ["overview?", "?", "matches?", "export?"].map((suffix) =>
        fetch(base + (suffix === "?" ? suffix : "/" + suffix) + q, { headers }),
      ),
    );
    for (const r of [overview, list, matches, csv]) expect(r.status).toBe(200);
    const stats = await overview.json(),
      rows = await list.json(),
      groups = await matches.json(),
      text = await csv.text();
    expect(stats.executions).toBe(2);
    expect(rows.total).toBe(2);
    expect(groups.manualComparisons).toHaveLength(1);
    expect(text).not.toContain("Other question");
    const html = renderToStaticMarkup(<ComparisonBars modes={stats.modes} />);
    expect(html).toContain("Fixed Size Retrieved chunks: 2");
    expect(html).toContain("Structure-based Retrieved chunks: 2");
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((e: Error | undefined) => (e ? reject(e) : resolve())),
    );
  }
}, 15000);
