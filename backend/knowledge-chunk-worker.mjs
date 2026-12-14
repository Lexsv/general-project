import {
  ChunkIntegrityProblem,
  validateIntegrity,
} from "./knowledge-chunk-integrity.mjs";
import { parentPort, workerData } from "node:worker_threads";
import { chunkingStrategies } from "./knowledge-splitters.mjs";
import {
  analyzeChunk,
  inspectStructure,
  makeChunk,
  summarize,
} from "./knowledge-quality.mjs";
import { DocumentProblem } from "./knowledge-extraction.mjs";
export async function generateBatch(doc, batch, progress = () => {}) {
  const chars = Array.from(doc.normalized_text);
  if (chars.length > batch.settings.maxInput)
    throw new DocumentProblem(
      "Normalized document exceeds Max input size. Increase the setting or select a smaller document.",
    );
  const spans = await chunkingStrategies[batch.strategy].split(
    doc,
    chars,
    batch.settings,
  );
  progress("Analyzing");
  const structure = inspectStructure(doc);
  const chunks = spans.map((span, i) => {
    const c = makeChunk(
      doc,
      batch,
      i,
      span,
      i ? spans[i - 1][1] : 0,
      chars,
      structure,
    );
    return { ...c, ...analyzeChunk(c, structure) };
  });
  progress("Validating");
  const integrity = validateIntegrity(
    chars,
    chunks,
    batch.settings,
    batch.strategy,
  );
  return { chunks, summary: summarize(chunks, structure.supported), integrity };
}
if (parentPort && workerData?.kind === "knowledge-chunk-batch") {
  try {
    const result = await generateBatch(
      workerData.doc,
      workerData.batch,
      (stage) => parentPort.postMessage({ stage }),
    );
    parentPort.postMessage({ result });
  } catch (e) {
    parentPort.postMessage({
      integrityFailed: e instanceof ChunkIntegrityProblem,
      error:
        e instanceof DocumentProblem
          ? e.message
          : "Chunk processing failed. Review the settings and retry.",
    });
  }
}
