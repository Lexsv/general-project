import { createRequire } from "node:module";
import remarkGfm from "remark-gfm";
import { visibleCitations } from "../shared/knowledge-citation-markdown.ts";
// Reuse the exact parser dependencies already installed with react-markdown;
// resolve relative to it so both pnpm and flat node_modules layouts work.
const markdownRequire = createRequire(
  createRequire(import.meta.url).resolve("react-markdown"),
);
const [{ unified }, { default: remarkParse }, { default: remarkRehype }] =
  await Promise.all(
    ["unified", "remark-parse", "remark-rehype"].map(
      (name) => import(markdownRequire.resolve(name)),
    ),
  );
const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkRehype);
import { DocumentProblem } from "./knowledge-extraction.mjs";
export const clarification =
  "Insufficient knowledge base context. Please clarify the question or provide a source containing the required evidence.";
// Offsets are UTF-16 string offsets, matching JavaScript slice() in the UI.
export function validateQuotations(response, sources) {
  let body;
  try {
    body = JSON.parse(response);
  } catch {
    if (response.trim().startsWith("{"))
      throw new DocumentProblem(
        "The model returned malformed evidence JSON.",
        502,
      );
    // Older/plain responses contain no structured quotations and cannot be verified.
    body = { answer: response, quotations: [], outcome: "answer" };
  }
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    typeof body.answer !== "string" ||
    !Array.isArray(body.quotations) ||
    !["answer", "insufficient_evidence"].includes(body.outcome)
  )
    throw new DocumentProblem(
      "The model returned an invalid evidence response contract.",
      502,
    );
  const context = new Map(sources.map((source) => [source.ref, source]));
  const confirmed = [],
    unconfirmed = [];
  const displayPairs = new Map();
  for (const [index, quote] of body.quotations.entries()) {
    const ref = typeof quote?.ref === "string" ? quote.ref : null;
    const text = typeof quote?.text === "string" ? quote.text : null;
    const source = context.get(ref);
    let reason =
      !ref || !source
        ? "unknown_source"
        : !text?.trim()
          ? "empty_quotation"
          : null;
    let ranges = [];
    if (!reason) {
      const key = JSON.stringify([ref, source.chunk_id, text]);
      const prior = displayPairs.get(key);
      if (prior) reason = prior.matched ? null : "not_verbatim";
      else {
        // Store the union of exact occurrence intervals once per source/text pair.
        // Each duplicate quotation still has its own evaluation record and count.
        for (
          let start = source.text.indexOf(text);
          start !== -1;
          start = source.text.indexOf(text, start + 1)
        ) {
          const end = start + text.length,
            last = ranges.at(-1);
          if (last && start <= last.end) last.end = Math.max(last.end, end);
          else ranges.push({ start, end });
        }
        displayPairs.set(key, { matched: ranges.length > 0 });
        if (!ranges.length) reason = "not_verbatim";
      }
    }
    if (reason) {
      unconfirmed.push({ index, ref, text, reason });
      continue;
    }
    confirmed.push({
      index,
      ref,
      text,
      chunk_id: source.chunk_id,
      document_id: source.document_id,
      file_name: source.file_name,
      title: source.title ?? null,
      section: source.section ?? null,
      ranges,
    });
  }
  const validRefs = new Set(confirmed.map((quote) => quote.ref));
  const references = visibleCitations(
    markdown.runSync(markdown.parse(body.answer)),
  );
  const unverifiedReferences = [...new Set(references)]
    .filter((ref) => !context.has(ref) || !validRefs.has(ref))
    .map((ref) => ({
      ref,
      reason: context.has(ref) ? "no_verified_quotation" : "unknown_source",
    }));
  const invalidReferences = unverifiedReferences
    .filter((ref) => ref.reason === "unknown_source")
    .map(({ ref }) => `[${ref}]`);
  const insufficient =
    body.outcome === "insufficient_evidence" ||
    !confirmed.length ||
    !body.answer.trim() ||
    !references.some((ref) => validRefs.has(ref));
  // Preserve failed references in mixed answers; the UI marks them unverified.
  const answer = insufficient ? clarification : body.answer;
  const total = body.quotations.length;
  const metrics = {
    citedSourceCount: new Set(references.filter((ref) => context.has(ref)))
      .size,
    totalQuotationCount: total,
    verifiedQuotationCount: confirmed.length,
    unverifiedQuotationCount: unconfirmed.length,
    unverifiedQuotationPercentage: total
      ? (unconfirmed.length / total) * 100
      : null,
  };
  return {
    answer,
    insufficient,
    quotationValidation: {
      version: 1,
      outcome: insufficient ? "insufficient_evidence" : "answer",
      confirmed,
      unconfirmed,
      invalidReferences,
      unverifiedReferences,
      metrics,
    },
    citationWarning:
      unconfirmed.length || unverifiedReferences.length
        ? "Some source references or quotations could not be verified. Marked passages confirm literal matching only, not factual correctness."
        : null,
  };
}
