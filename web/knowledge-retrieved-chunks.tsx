import { useEffect, useRef } from "react";
import { Box, Chip, Stack, Tooltip, Typography } from "@mui/material";
import CheckCircleOutline from "@mui/icons-material/CheckCircleOutline";
import type {
  RagSource,
  RagStats,
  QuotationValidation,
} from "../shared/knowledge-rag-config";
export type ChunkSnapshot = Partial<RagSource> & { chunk_id: string };
const metric = (value: number | null | undefined) =>
  typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : "Unavailable";
export function chunkRetrievalDetails(
  source: ChunkSnapshot,
  stats?: Partial<RagStats>,
) {
  const candidate = stats?.hybrid?.candidates.find(
      (c) => c.chunk_id === source.chunk_id,
    ),
    raw = stats?.rawCandidates?.find((c) => c.chunk_id === source.chunk_id);
  const merged = !!stats?.hybrid || source.search_source === "hybrid";
  const validRank = (rank: number | null | undefined) =>
    typeof rank === "number" && Number.isInteger(rank) && rank > 0;
  const vectorRank =
    source.vector_rank ??
    candidate?.vector_rank ??
    (!merged && source.search_source === "vector" ? source.rank : undefined) ??
    (!merged && raw?.rank != null ? raw.rank : undefined);
  const lexicalRank =
    source.lexical_rank ??
    candidate?.lexical_rank ??
    (source.search_source === "lexical" ? source.rank : undefined);
  const vector =
    validRank(source.vector_rank ?? candidate?.vector_rank) ||
    source.search_source === "vector" ||
    raw?.search_source === "vector" ||
    Number.isFinite(source.cosine_similarity ?? candidate?.cosine_similarity) ||
    (!merged &&
      !source.search_source &&
      !!raw &&
      !!stats?.collection &&
      !!stats.embeddingModel);
  const lexical =
    validRank(lexicalRank) ||
    source.search_source === "lexical" ||
    raw?.search_source === "lexical" ||
    Number.isFinite(source.bm25_score ?? candidate?.bm25_score);
  const cosine =
    source.cosine_similarity ??
    candidate?.cosine_similarity ??
    (vector && !merged ? source.score : null);
  const bm25 =
    source.bm25_score ??
    candidate?.bm25_score ??
    (source.search_source === "lexical" ? source.score : null);
  const rrf = source.rrf_score ?? candidate?.rrf_score;
  return {
    vector,
    lexical,
    vectorRank: vector ? vectorRank : undefined,
    lexicalRank: lexical ? lexicalRank : undefined,
    cosine,
    bm25,
    rrf,
    included:
      source.included_in_context ??
      candidate?.included_in_context ??
      raw?.included_in_context,
  };
}

export function QuotationText({
  text,
  ranges,
}: {
  text: string;
  ranges: { start: number; end: number }[];
}) {
  const merged: { start: number; end: number }[] = [];
  for (const range of [...ranges].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  )) {
    if (
      !Number.isInteger(range.start) ||
      !Number.isInteger(range.end) ||
      range.start < 0 ||
      range.end > text.length ||
      range.end <= range.start
    )
      continue;
    const last = merged.at(-1);
    if (last && range.start <= last.end)
      last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  let offset = 0;
  return (
    <>
      {merged.map((range, i) => {
        const before = text.slice(offset, range.start);
        offset = range.end;
        return (
          <span key={i}>
            {before}
            <mark style={{ backgroundColor: "#fff2ad", color: "inherit" }}>
              {text.slice(range.start, range.end)}
            </mark>
          </span>
        );
      })}
      {text.slice(offset)}
    </>
  );
}
export function RetrievedChunks({
  sources,
  stats,
  validation,
  compact = false,
  focus,
}: {
  sources?: ChunkSnapshot[];
  stats?: Partial<RagStats>;
  validation?: QuotationValidation | null;
  compact?: boolean;
  focus?: { ref: string; request: number } | null;
}) {
  const nodes = useRef(new Map<string, HTMLDetailsElement>());
  useEffect(() => {
    if (!focus) return;
    const source = sources?.find((s) => s.ref === focus.ref);
    const node = source && nodes.current.get(source.chunk_id);
    if (node) {
      node.open = true;
      node.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
      node.focus({ preventScroll: true });
    }
  }, [focus]);
  return (
    <Stack spacing={1}>
      {sources?.length ? (
        sources.map((s, index) => {
          const details = chunkRetrievalDetails(s, stats);
          return (
            <Box
              key={s.chunk_id}
              ref={(node: HTMLDetailsElement | null) => {
                if (node) nodes.current.set(s.chunk_id, node);
                else nodes.current.delete(s.chunk_id);
              }}
              component="details"
              tabIndex={-1}
              sx={{
                p: 1.25,
                border: "1px solid",
                borderColor: "divider",
                borderRadius: 1,
              }}
            >
              <Box
                component="summary"
                sx={{ cursor: "pointer", overflowWrap: "anywhere" }}
              >
                <Typography component="span" variant="subtitle2">
                  {s.ref ? `[${s.ref}] ` : ""}
                  {s.file_name ?? "Document unavailable"}
                  {validation?.confirmed.some(
                    (q) => q.chunk_id === s.chunk_id,
                  ) && (
                    <Tooltip title="Quotation verified by literal matching only; factual correctness is not guaranteed.">
                      <CheckCircleOutline
                        color="success"
                        fontSize="small"
                        aria-label="Verified quotation"
                        sx={{ ml: 0.5, verticalAlign: "middle" }}
                      />
                    </Tooltip>
                  )}
                </Typography>
                <Box
                  component="span"
                  sx={{
                    display: "inline-flex",
                    gap: 0.5,
                    mx: 1,
                    verticalAlign: "middle",
                  }}
                >
                  {details.vector && (
                    <Chip
                      component="span"
                      size="small"
                      variant="outlined"
                      color="primary"
                      label="Vector"
                      sx={{ height: 20, fontSize: 11 }}
                    />
                  )}
                  {details.lexical && (
                    <Chip
                      component="span"
                      size="small"
                      variant="outlined"
                      color="secondary"
                      label="BM25"
                      sx={{ height: 20, fontSize: 11 }}
                    />
                  )}
                  {!details.vector && !details.lexical && (
                    <Typography
                      component="span"
                      variant="caption"
                      color="text.secondary"
                    >
                      Retrieval source unavailable
                    </Typography>
                  )}
                </Box>
                {!compact && (
                  <>
                    {` · rank ${s.final_rank ?? index + 1} · `}
                    {details.rrf != null
                      ? `RRF ${metric(details.rrf)}`
                      : details.lexical
                        ? `BM25 ${metric(details.bm25)}`
                        : details.vector
                          ? `Cosine similarity ${metric(details.cosine)}`
                          : "Score unavailable"}
                  </>
                )}
              </Box>
              {!compact && details.vector && (
                <Typography variant="caption" display="block">
                  Vector rank: {metric(details.vectorRank)} · Cosine similarity:{" "}
                  {metric(details.cosine)}
                </Typography>
              )}
              {!compact && details.lexical && (
                <Typography variant="caption" display="block">
                  BM25 rank: {metric(details.lexicalRank)} · BM25 score:{" "}
                  {metric(details.bm25)}
                </Typography>
              )}
              {!compact && details.rrf != null && (
                <Typography variant="caption" display="block">
                  RRF score: {metric(details.rrf)}
                </Typography>
              )}
              <Typography variant="caption" display="block">
                Included in context:{" "}
                {details.included === true
                  ? "Yes"
                  : details.included === false
                    ? "No"
                    : "Unavailable"}
              </Typography>
              <Typography variant="caption">
                {[
                  s.section,
                  s.page_references?.length
                    ? "Pages " + s.page_references.join(", ")
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Typography>
              <Typography
                sx={{
                  whiteSpace: "pre-wrap",
                  overflowWrap: "anywhere",
                  my: 1,
                }}
              >
                {s.text == null ? (
                  "Historical chunk text unavailable"
                ) : (
                  <QuotationText
                    text={s.text}
                    ranges={
                      validation?.confirmed
                        .filter((q) => q.chunk_id === s.chunk_id)
                        .flatMap((q) => q.ranges) ?? []
                    }
                  />
                )}
              </Typography>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ overflowWrap: "anywhere" }}
              >
                {s.source} · {s.chunking_strategy} · {s.chunk_id}
              </Typography>
            </Box>
          );
        })
      ) : (
        <Typography color="text.secondary">
          {stats?.enabled === false
            ? "Retrieval was disabled for this question."
            : "No retrieved chunks to display."}
        </Typography>
      )}
      {!compact && !!sources?.length && (
        <Typography variant="caption" color="text.secondary">
          {sources.some((s) => chunkRetrievalDetails(s, stats).rrf != null)
            ? "Ranked by Reciprocal Rank Fusion (RRF), not cosine similarity."
            : sources.every((s) => {
                  const detail = chunkRetrievalDetails(s, stats);
                  return detail.lexical && !detail.vector;
                })
              ? "Ranked by BM25: lower scores are better. Scores are not comparable with vector similarity."
              : sources.every((s) => chunkRetrievalDetails(s, stats).vector)
                ? "Ranked by Cosine similarity."
                : "Ranking scores use their recorded retrieval source. Missing values are unavailable."}
        </Typography>
      )}
    </Stack>
  );
}
