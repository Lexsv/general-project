import {characterCount as charCount, documentFormat} from "../shared/knowledge-ingestion";
export {characterCount as charCount, fileSize} from "../shared/knowledge-ingestion";
export const fileKind = (name:string) => documentFormat(name)?.kind;
import type {ChunkSettings,Strategy} from "../shared/knowledge-chunk-config";
export {defaults,strategies,settingsIssue,type ChunkSettings,type Strategy} from "../shared/knowledge-chunk-config";
export const structuralWarnings = [
  "Sentence split",
  "Function split",
  "Table split",
  "List split",
] as const;
export const contextWarnings = [
  "Missing heading context",
  "Missing function signature",
] as const;
export type StructuralWarning = (typeof structuralWarnings)[number];
export type ContextWarning = (typeof contextWarnings)[number];
export type FileKind = "Markdown" | "Text" | "PDF" | "Source code";
export interface KnowledgeDocument {
  id: string;
  title: string;
  name: string;
  kind: FileKind;
  bytes: number;
  added: string;
}
export interface Chunk {
  id: string;
  docId: string;
  strategy: Strategy;
  section: string;
  text: string;
  structural: StructuralWarning[];
  context: ContextWarning[];
  settings: ChunkSettings;
  approved: boolean;
}
export function comparison(chunks: Chunk[]) {
  const sizes = chunks.map((c) => charCount(c.text));
  const structural = structuralWarnings.map(
    (w) => chunks.filter((c) => c.structural.includes(w)).length,
  );
  const context = contextWarnings.map(
    (w) => chunks.filter((c) => c.context.includes(w)).length,
  );
  return {
    count: sizes.length,
    min: sizes.length ? Math.min(...sizes) : 0,
    max: sizes.length ? Math.max(...sizes) : 0,
    avg: sizes.length
      ? Math.round(sizes.reduce((sum, n) => sum + n, 0) / sizes.length)
      : 0,
    structural,
    context,
    violations: structural.reduce((a, b) => a + b, 0),
    missing: chunks.filter((c) => c.context.length > 0).length,
    distribution: [
      sizes.filter((n) => n <= 80).length,
      sizes.filter((n) => n > 80 && n <= 120).length,
      sizes.filter((n) => n > 120).length,
    ],
  };
}
