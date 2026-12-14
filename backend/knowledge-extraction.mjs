import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { characterCount, ingestionConfig } from "../shared/knowledge-ingestion.ts";
const exec = promisify(execFile);

export class DocumentProblem extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}
export async function extractDocument(bytes, kind, path) {
  const pdf = bytes.subarray(0, 5).equals(Buffer.from("%PDF-"));
  if (kind === "PDF") {
    if (!pdf)
      throw new DocumentProblem(
        "The file does not have a PDF signature. Export a new text-based PDF.",
      );
    let result;
    try {
      result = await exec(
        "mutool",
        ["draw", "-q", "-F", "txt", "-o", "-", path],
        {
          timeout: ingestionConfig.pdfTimeoutMs,
          maxBuffer: ingestionConfig.pdfOutputBytes,
          encoding: "utf8",
          killSignal: "SIGKILL",
        },
      );
    } catch (e) {
      if (e.code === "ENOENT")
        throw new DocumentProblem(
          "MuPDF mutool is unavailable on the backend. Restore the extractor and retry.",
        );
      if (e.killed || e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
        throw new DocumentProblem(
          "PDF extraction exceeded the time or output limit. Split the source PDF and upload again.",
        );
      throw new DocumentProblem(
        "PDF extraction failed. Check for corruption or password protection and upload an unlocked copy.",
      );
    }
    // MuPDF text output terminates each physical page with form feed and newline.
    const pages = result.stdout.split("\f");
    if (pages.length > 1 && !pages.at(-1).trim()) pages.pop();
    const warnings = [
      "PDF text order follows the text layer. Columns, tables and spacing may differ from the page layout.",
    ];
    if (result.stderr.trim())
      warnings.push(
        "The PDF reader reported a diagnostic while extracting text.",
      );
    if (pages.some((s) => !s.trim()) && pages.some((s) => s.trim()))
      warnings.push("At least one page has no extractable text.");
    return {
      text: pages.join("\f"),
      encoding: "PDF text layer (UTF-8)",
      pageCount: pages.length,
      warnings,
    };
  }
  if (
    pdf ||
    bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4])) ||
    bytes.subarray(0, 4).equals(Buffer.from([137, 80, 78, 71]))
  )
    throw new DocumentProblem(
      "The file content is binary and does not match its text format.",
    );
  const encoding =
    bytes[0] === 255 && bytes[1] === 254
      ? "utf-16le"
      : bytes[0] === 254 && bytes[1] === 255
        ? "utf-16be"
        : "utf-8";
  let text;
  try {
    text = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new DocumentProblem(
      "Invalid text encoding. Save as UTF-8 or BOM-marked UTF-16 and upload again.",
    );
  }
  if (text.includes("\0"))
    throw new DocumentProblem(
      "Unexpected NUL bytes. Check for binary data or save as UTF-8.",
    );
  return { text, encoding, pageCount: null, warnings: [] };
}

export function normalizeDocument(text, kind) {
  const warnings = [];
  let normalized = text.replace(/^\uFEFF/u, "").replace(/\r\n?/g, "\n");
  const controls = /[\u0001-\u0008\u000b\u000e-\u001f\u007f-\u009f]/g;
  normalized = normalized.replace(controls, () => {
    if (!warnings.length)
      warnings.push("Removed non-printing control characters.");
    return "";
  });
  if (kind === "Text") normalized = normalized.replace(/\n{4,}/g, "\n\n\n");
  const transformations=[];
  if(text.startsWith("\uFEFF"))transformations.push("Removed byte order mark");
  if(text.includes("\r"))transformations.push("Normalized line endings");
  if(warnings.length)transformations.push(...warnings);
  if(kind==="Text" && /\n{4,}/.test(text.replace(/\r\n?/g,"\n").replace(controls,"")))transformations.push("Reduced excess blank lines");
  const structure = { pages: [], sections: [], transformations };
  if (kind === "PDF") {
    let start = 0;
    for (const [i, page] of normalized.split("\f").entries()) {
      const end = start + characterCount(page);
      structure.pages.push({ page: i + 1, start, end });
      start = end + 1;
    }
  }
  if (kind === "Markdown") {
    let fence = "";
    normalized.split("\n").forEach((line, i) => {
      const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (
        marker &&
        (!fence ||
          (marker[1][0] === fence[0] &&
            marker[1].length >= fence.length &&
            !marker[2].trim()))
      ) {
        fence = fence ? "" : marker[1];
        return;
      }
      const heading = !fence && line.match(/^ {0,3}(#{1,6})\s+(.+)$/);
      if (heading)
        structure.sections.push({
          line: i + 1,
          level: heading[1].length,
          title: heading[2].trim(),
        });
    });
  }
  return { text: normalized, warnings, structure };
}
export function preflight(kind, extracted, normalized, warnings) {
  if (!extracted.trim() || !normalized.trim())
    throw new DocumentProblem(
      kind === "PDF"
        ? "No extractable text layer. This PDF requires OCR, which is unavailable."
        : "The document contains no readable text.",
    );
  if (
    characterCount(extracted) > ingestionConfig.maxCharacters ||
    characterCount(normalized) > ingestionConfig.maxCharacters
  )
    throw new DocumentProblem(
      "Document exceeds the " +
        ingestionConfig.maxCharacters.toLocaleString("en-US") +
        " character input limit. Split it before uploading. No text was truncated.",
    );
  return warnings.length ? "Passed with warnings" : "Passed";
}
