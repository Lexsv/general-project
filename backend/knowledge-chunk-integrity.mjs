import { createHash } from "node:crypto";
import { DocumentProblem } from "./knowledge-extraction.mjs";
export class ChunkIntegrityProblem extends DocumentProblem {}
export const sha = (text) => createHash("sha256").update(text).digest("hex");
export function validateIntegrity(chars, chunks, settings, strategy) {
  let end = 0,
    start = -1;
  for (const [i, c] of chunks.entries()) {
    const len = c.end_offset - c.start_offset;
    if (
      !Number.isSafeInteger(c.start_offset) ||
      !Number.isSafeInteger(c.end_offset) ||
      c.start_offset <= start ||
      c.start_offset > end ||
      c.end_offset <= end ||
      c.end_offset > chars.length ||
      len !== c.character_count ||
      len > settings.size ||
      c.chunk_index !== i ||
      c.actual_overlap !== end - c.start_offset ||
      c.actual_overlap > settings.overlap ||
      c.text !== chars.slice(c.start_offset, c.end_offset).join("") ||
      sha(c.text) !== c.content_hash ||
      (strategy === "Fixed Size" &&
        ((i > 0 && c.actual_overlap !== settings.overlap) ||
          (c.end_offset < chars.length && len !== settings.size)))
    )
      throw new ChunkIntegrityProblem(
        "Integrity failed at chunk " +
          (i + 1) +
          ". Previous validated results remain available.",
      );
    end = c.end_offset;
    start = c.start_offset;
  }
  if (!chunks.length || end !== chars.length)
    throw new ChunkIntegrityProblem(
      "Integrity failed: incomplete normalized source coverage.",
    );
  return "Passed";
}
