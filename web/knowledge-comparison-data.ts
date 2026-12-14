import {
  strategies,
  structuralMetrics,
  contextMetrics,
  type ChunkBatch,
  type QualityMetric,
} from "../shared/knowledge-chunk-config.ts";
export function compareBatches(batches: ChunkBatch[]) {
  const summaries = strategies.map((strategy) => {
    const rows = batches.filter(
      (b) => b.strategy === strategy && b.active && b.summary,
    );
    const nums = rows.map((b) => b.summary!);
    const sum = (get: (s: (typeof nums)[number]) => number) =>
      nums.reduce((a, s) => a + get(s), 0);
    const count = sum((s) => s.count);
    const metrics = new Map<
      QualityMetric,
      { value: number; supported: number }
    >();
    for (const key of [...structuralMetrics, ...contextMetrics]) {
      const supported = nums.filter((s) => s.metrics[key] !== undefined);
      if (supported.length)
        metrics.set(key, {
          value: supported.reduce((a, s) => a + s.metrics[key]!, 0),
          supported: supported.length,
        });
    }
    return {
      rows,
      count,
      min: count ? Math.min(...nums.map((s) => s.min)) : null,
      max: count ? Math.max(...nums.map((s) => s.max)) : null,
      avg: count ? Math.round((10 * sum((s) => s.total)) / count) / 10 : null,
      structural: sum((s) => s.structuralAffected),
      context: sum((s) => s.contextAffected),
      duplicates: rows.reduce((a, b) => a + b.duplicates, 0),
      integrity:
        rows.length && rows.every((b) => b.integrity === "Passed")
          ? "Passed"
          : "—",
      metrics,
      distribution: [0, 1, 2].map((i) => sum((s) => s.distribution[i])),
    };
  });
  const [a, b] = summaries;
  const right = new Map(b.rows.map((x) => [x.document_id, x]));
  const mismatchedSources =
    a.rows.length !== b.rows.length ||
    a.rows.some((x) => right.get(x.document_id)?.source_hash !== x.source_hash);
  const differentSettings =
    new Set(
      [...a.rows, ...b.rows].map((x) =>
        [x.settings.size, x.settings.overlap, x.settings.maxInput].join("/"),
      ),
    ).size > 1 || new Set(b.rows.map((x) => x.settings.separators)).size > 1;
  return { summaries, mismatchedSources, differentSettings };
}
