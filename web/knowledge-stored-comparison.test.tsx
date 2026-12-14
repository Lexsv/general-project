import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StoredComparison } from "./knowledge-stored-comparison";
import { WarningDonut, warningChartColors } from "./knowledge-warning-donut";
import { compareBatches } from "./knowledge-comparison-data";
import {
  contextMetrics,
  structuralMetrics,
  defaults,
  type ChunkBatch,
  type Strategy,
} from "../shared/knowledge-chunk-config";
function batch(
  strategy: Strategy,
  count = 4,
  structural = 1,
  context = 2,
): ChunkBatch {
  return {
    batch_id: strategy,
    document_id: "synthetic",
    file_name: "synthetic.txt",
    strategy,
    settings: defaults[strategy],
    status: "Approved",
    active: 1,
    created_at: "2026-12-03",
    completed_at: null,
    approved_at: null,
    source_hash: "same-source",
    integrity: "Passed",
    error: null,
    duplicates: 1,
    summary: {
      count,
      min: 100,
      max: 500,
      total: count * 300,
      structuralAffected: structural,
      contextAffected: context,
      distribution: [1, count - 2, 1],
      metrics: Object.fromEntries(
        [...structuralMetrics, ...contextMetrics].map((key, i) => [key, i + 1]),
      ),
    },
  };
}
const fixed = batch("Fixed Size"),
  structured = batch("Structure-based", 6, 3, 6);
it("groups all original metrics into four outlined cards with unchanged side-by-side values and calculations", () => {
  const input = [fixed, structured],
    before = structuredClone(input),
    summary = compareBatches(input);
  const html = renderToStaticMarkup(<StoredComparison batches={input} />);
  for (const title of [
    "Chunk Statistics",
    "Structural Integrity",
    "Context Integrity",
    "Quality &amp; Validation",
  ])
    expect(html).toContain(title);
  const cards = html.match(/class="[^"]*MuiCard-root[^"]*"/g) ?? [];
  expect(cards).toHaveLength(4);
  for (const card of cards) expect(card).toContain("MuiPaper-outlined");
  const tables = html.match(/<table\b[\s\S]*?<\/table>/g)!;
  expect(tables).toHaveLength(4);
  expect(
    tables.map(
      (table) =>
        (table.match(/<tbody\b[\s\S]*?<\/tbody>/)?.[0].match(/<tr\b/g) ?? [])
          .length,
    ),
  ).toEqual([4, 6, 6, 4]);
  for (const table of tables) {
    const head = table.match(/<thead\b[\s\S]*?<\/thead>/)![0];
    for (const label of ["Metric", "Fixed Size", "Structure-based"])
      expect(head).toContain(label);
  }
  for (const label of [
    ...structuralMetrics,
    ...contextMetrics,
    "Total chunks",
    "Minimum size",
    "Average size",
    "Maximum size",
    "Chunks with structural warnings",
    "Chunks with context warnings",
    "Exact duplicate occurrences",
    "Integrity validation",
  ])
    expect(tables.join("")).toContain(label);
  expect(html).toContain(
    "Structural totals count distinct source boundaries per document and",
  );
  expect(html).toContain("Context totals count affected chunks.");
  expect(input).toEqual(before);
  expect(compareBatches(input)).toEqual(summary);
});
it("uses affected chunk counts for four independent warning donuts rather than boundary violations", () => {
  const html = renderToStaticMarkup(
    <StoredComparison batches={[fixed, structured]} />,
  );
  expect(html.match(/<svg\b/g)).toHaveLength(4);
  for (const label of [
    "Structural warnings — Fixed Size: 25.0%; 1 / 4 chunks",
    "Structural warnings — Structure-based: 50.0%; 3 / 6 chunks",
    "Context warnings — Fixed Size: 50.0%; 2 / 4 chunks",
    "Context warnings — Structure-based: 100.0%; 6 / 6 chunks",
  ])
    expect(html).toContain(label);
  expect(html).toContain(warningChartColors.warning);
  expect(html).toContain(warningChartColors.clear);
  expect(html).toContain("Structural and context warnings can overlap");
});
for (const [affected, total, expected, dash] of [
  [0, 4, "0.0%", "0 100"],
  [4, 4, "100.0%", "100 0"],
  [1, 4, "25.0%", "25 75"],
  [0, 0, "No chunks", null],
  [null, 4, "Unavailable", null],
  [undefined, 4, "Unavailable", null],
  [2, null, "Unavailable", null],
  [5, 4, "Unavailable", null],
  [NaN, 4, "Unavailable", null],
] as const)
  it(`warning chart handles ${String(affected)} / ${String(total)} honestly`, () => {
    const html = renderToStaticMarkup(
      <WarningDonut
        kind="Structural"
        strategy="Fixed Size"
        affected={affected}
        total={total}
      />,
    );
    expect(html).toContain(expected);
    if (dash !== null) expect(html).toContain(`stroke-dasharray="${dash}"`);
    else {
      expect(html).not.toContain("stroke-dasharray");
      expect(html).toContain(`stroke="${warningChartColors.unavailable}"`);
    }
    if (affected == null || Number.isNaN(affected))
      expect(html).toContain("Unavailable /");
    expect(html).not.toContain("NaN%");
    expect(html).not.toContain("Infinity");
  });
it("preserves unsupported and partial assessment text without inventing a zero warning percentage", () => {
  const unknown = {
    ...fixed,
    batch_id: "unknown",
    document_id: "other",
    summary: { ...fixed.summary!, structuralAffected: undefined, metrics: {} },
  } as unknown as ChunkBatch;
  const html = renderToStaticMarkup(
    <StoredComparison batches={[fixed, unknown]} />,
  );
  expect(html).toContain("1/2 documents assessed");
  expect(html).toContain("Unsupported");
  expect(html).toContain(
    "Structural warnings — Fixed Size: Unavailable; Unavailable / 8 chunks",
  );
  expect(html).toContain("Context warnings — Fixed Size: 50.0%; 4 / 8 chunks");
  expect(html).not.toContain("NaN");
});
it("keeps empty and missing-strategy data distinct from measured 0% rates", () => {
  expect(renderToStaticMarkup(<StoredComparison batches={[]} />)).toContain(
    "Generate a batch",
  );
  const html = renderToStaticMarkup(<StoredComparison batches={[fixed]} />);
  expect(html).toContain(
    "Structural warnings — Structure-based: No chunks; Unavailable / 0 chunks",
  );
  expect(html).not.toContain("Structure-based: 0.0%");
});
