export const ingestionConfig = Object.freeze({
  route: "/api/knowledge/documents",
  maxBytes: 8 * 1024 * 1024,
  maxCharacters: 1_000_000,
  pdfTimeoutMs: 30_000,
  pdfOutputBytes: 16 * 1024 * 1024,
});

export const formats = [
  {
    kind: "Markdown",
    mime: "text/markdown",
    pattern: /(?:^readme$|\.(?:md|mdown|markdown)$)/i,
  },
  { kind: "Text", mime: "text/plain", pattern: /\.txt$/i },
  { kind: "PDF", mime: "application/pdf", pattern: /\.pdf$/i },
  {
    kind: "Source code",
    mime: "text/plain",
    pattern:
      /\.(?:[cm]?[jt]sx?|py|java|kts?|go|rs|c|cc|cpp|hpp|h|cs|swift|rb|php|sh|sql|css|html|vue|svelte)$/i,
  },
] as const;
export const documentFormat = (name: string) =>
  formats.find((f) => f.pattern.test(name));
export function uploadIssue(name: string, bytes: number) {
  if (
    !name ||
    name.length > 200 ||
    name.startsWith(".") ||
    name !== name.trim() ||
    /[\\/:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name)
  )
    return "Choose a file with a plain file name, without a path or control characters.";
  if (!documentFormat(name))
    return "Unsupported format. Choose Markdown, README, plain text, PDF or source code.";
  if (!Number.isSafeInteger(bytes) || bytes <= 0)
    return "The file is empty. Choose a non-empty file.";
  if (bytes > ingestionConfig.maxBytes)
    return "File exceeds the 8 MiB upload limit.";
  return "";
}
export const characterCount = (s: string) => {
  let count = 0;
  for (const _ of s) count++;
  return count;
};
export const fileSize = (n: number) =>
  n < 1024
    ? n + " B"
    : n < 1048576
      ? (n / 1024).toFixed(1) + " KiB"
      : (n / 1048576).toFixed(1) + " MiB";
export type ProcessingStatus =
  | "Storing"
  | "Uploaded"
  | "Extracting"
  | "Normalizing"
  | "Validating"
  | "Ready"
  | "Failed"
  | "Deleting";
export const isProcessing = (s: ProcessingStatus) =>
  !["Ready", "Failed", "Deleting"].includes(s);
export interface DocumentRecord {
  document_id: string;
  title: string;
  file_name: string;
  source: string;
  file_type: (typeof formats)[number]["kind"];
  mime_type: string;
  file_size: number;
  content_hash: string;
  created_at: string;
  processed_at: string | null;
  page_count: number | null;
  extracted_character_count: number;
  normalized_character_count: number;
  processing_status: ProcessingStatus;
  validation: "Pending" | "Passed" | "Passed with warnings" | "Failed";
  warnings: string[];
  error: string | null;
  encoding: string | null;
}
export interface DocumentDetail extends DocumentRecord {
  extracted_text: string | null;
  normalized_text: string | null;
  structure: {
    transformations?:string[];
    pages: { page: number; start: number; end: number }[];
    sections: { line: number; level: number; title: string }[];
  };
}
