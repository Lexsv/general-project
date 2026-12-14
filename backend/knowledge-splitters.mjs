import { ChunkIntegrityProblem } from "./knowledge-chunk-integrity.mjs";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import { characterCount } from "../shared/knowledge-ingestion.ts";
import { DocumentProblem } from "./knowledge-extraction.mjs";

import { sentenceEnds } from "./knowledge-boundaries.mjs";
const extLang = {
  js: "js",
  jsx: "js",
  ts: "js",
  tsx: "js",
  mjs: "js",
  cjs: "js",
  py: "python",
  java: "java",
  kt: "java",
  kts: "java",
  cpp: "cpp",
  c: "cpp",
  h: "cpp",
  go: "go",
  rs: "rust",
  rb: "ruby",
  php: "php",
  html: "html",
  swift: "swift",
};
function separators(doc, profile) {
  const items = [];
  if (profile === "Document-aware") {
    if (doc.file_type === "PDF") items.push("\f");
    if (doc.file_type === "Source code") {
      const lang = extLang[doc.file_name.split(".").at(-1).toLowerCase()];
      items.push("\nexport ", "\nfun ", "\n    def ", "\n    fun ");
      if (lang)
        items.push(
          ...RecursiveCharacterTextSplitter.getSeparatorsForLanguage(
            lang,
          ).filter((s) => s.trim()),
        );
    } else items.push("\n#", "\nChapter ", "\nSection ");
    if (doc.file_type === "Markdown") items.push("\n"); // Preserve whole runs of list, table and fenced lines when they fit.
  }
  if (profile !== "Words and characters")
    items.push("\n\n", ".", "?", "!", "。", "！", "？", "\n");
  return [...new Set([...items, " ", ""])];
}
function markdownBlocks(text) {
  const parts = [];
  let current = "",
    type = "",
    fence = "";
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const marker = line.match(/^ {0,3}(\x60{3,}|~{3,})/);
    const kind =
      fence || marker
        ? "fence"
        : /^\s*\|/.test(line)
          ? "table"
          : /^\s*(?:[-*+]|\d+[.)])\s/.test(line)
            ? "list"
            : /^#{1,6}\s/.test(line)
              ? "heading"
              : line.trim()
                ? "prose"
                : "blank";
    if (current && (kind !== type || kind === "heading")) {
      parts.push(current);
      current = "";
    }
    current += line;
    type = kind;
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length)
        fence = "";
    }
  }
  if (current) parts.push(current);
  return parts;
}
// The pinned library trims merged output and splits its last fallback into UTF-16 units.
// Keep its recursion and merging, overriding those two behaviors for lossless source spans.
class SourceSplitter extends RecursiveCharacterTextSplitter {
  joinDocs(parts, separator) {
    return parts.join(separator) || null;
  }
  splitOnSeparator(text, separator) {
    if (!separator) {
      const chars = Array.from(text),
        parts = [];
      for (let i = 0; i < chars.length; i += this.chunkSize)
        parts.push(chars.slice(i, i + this.chunkSize).join(""));
      return parts;
    }
    if (this.markdown && separator === "\n") return markdownBlocks(text);
    if ([".", "!", "?", "。", "！", "？"].includes(separator)) {
      const parts = [];
      let start = 0;
      for (const end of sentenceEnds(text)) {
        parts.push(text.slice(start, end));
        start = end;
      }
      if (start < text.length) parts.push(text.slice(start));
      return parts;
    }
    return super.splitOnSeparator(text, separator);
  }
}
// Bound materialized batch work before SQLite publication, including extreme overlap settings.
const maxChunks = 12000,
  maxOutput = 8_000_000;
function checkBudget(count, chars) {
  if (count > maxChunks || chars > maxOutput)
    throw new DocumentProblem(
      "Batch would exceed the generation budget (12,000 chunks or 8 million output characters). Increase chunk size or reduce overlap.",
    );
}
/** @typedef {{split(doc:object, chars:string[], settings:object):Promise<Array<[number,number]>>}} ChunkingStrategy */
/** @implements {ChunkingStrategy} */
export class FixedSizeChunkingStrategy {
  async split(doc, chars, { size, overlap }) {
    const spans = [];
    let output = 0;
    for (let start = 0; start < chars.length; start += size - overlap) {
      const end = Math.min(chars.length, start + size);
      output += end - start;
      checkBudget(spans.length + 1, output);
      spans.push([start, end]);
      if (end === chars.length) break;
    }
    return spans;
  }
}
/** @implements {ChunkingStrategy} */
export class StructureBasedChunkingStrategy {
  async split(doc, chars, s) {
    if (chars.length <= s.size) return [[0, chars.length]];
    if (Math.ceil(chars.length / s.size) > maxChunks)
      checkBudget(maxChunks + 1, 0);
    const splitter = new SourceSplitter({
      chunkSize: s.size,
      chunkOverlap: 0,
      keepSeparator: true,
      lengthFunction: characterCount,
      separators: separators(doc, s.separators),
    });
    splitter.markdown =
      doc.file_type === "Markdown" && s.separators === "Document-aware";
    const cores = await splitter.splitText(doc.normalized_text);
    let cursor = 0,
      output = 0;
    const spans = [];
    for (const core of cores) {
      const length = characterCount(core),
        end = cursor + length;
      if (
        !length ||
        end > chars.length ||
        chars.slice(cursor, end).join("") !== core
      )
        throw new ChunkIntegrityProblem(
          "Splitter lost source alignment; integrity validation failed.",
        );
      const earliest = Math.max(
        spans.at(-1)?.[0] + 1 || 0,
        cursor - s.overlap,
        end - s.size,
        0,
      );
      let start = earliest;
      // Prefer a whole preceding word/line for overlap. Long unbroken tokens can have zero overlap.
      while (start < cursor && start > 0 && !/\s/u.test(chars[start - 1]))
        start++;
      output += end - start;
      checkBudget(spans.length + 1, output);
      spans.push([start, end]);
      cursor = end;
    }
    if (cursor !== chars.length)
      throw new ChunkIntegrityProblem(
        "Splitter did not cover the complete normalized source.",
      );
    return spans;
  }
}
export const chunkingStrategies = {
  "Fixed Size": new FixedSizeChunkingStrategy(),
  "Structure-based": new StructureBasedChunkingStrategy(),
};
