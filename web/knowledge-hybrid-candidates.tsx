import {
  Box,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import type { HybridDiagnostics } from "../shared/knowledge-rag-config";

const score = (value: number | null | undefined) =>
  value == null ? "—" : value.toPrecision(6);
export function HybridCandidates({ hybrid }: { hybrid: HybridDiagnostics }) {
  return (
    <Box>
      <Typography variant="subtitle2">Hybrid candidate comparison</Typography>
      <Typography variant="caption">
        Equal-weight RRF (k = 60). Cosine, BM25 and RRF scores are separate
        measures. Final Top K selects at most {hybrid.finalTopK} chunks.
      </Typography>
      <TableContainer>
        <Table size="small" aria-label="Hybrid candidate comparison">
          <TableHead>
            <TableRow>
              {[
                "Chunk",
                "Document/source",
                "Vector Rank",
                "Cosine Similarity",
                "Lexical Rank",
                "BM25 Score",
                "RRF Score",
                "Final Rank",
                "Included in Context",
              ].map((label) => (
                <TableCell key={label}>{label}</TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {hybrid.candidates.map((c) => (
              <TableRow key={c.chunk_id} selected={c.selected}>
                <TableCell>
                  <Box component="details">
                    <Box
                      component="summary"
                      sx={{ cursor: "pointer", overflowWrap: "anywhere" }}
                    >
                      {c.chunk_id}
                    </Box>
                    <Typography variant="body2" sx={{ whiteSpace: "pre-wrap" }}>
                      {c.text}
                    </Typography>
                    <Typography variant="caption">
                      {c.section}{" "}
                      {c.page_references?.length
                        ? `Pages ${c.page_references.join(", ")}`
                        : ""}{" "}
                      · {c.chunking_strategy}
                    </Typography>
                  </Box>
                </TableCell>
                <TableCell>{c.file_name ?? c.source}</TableCell>
                <TableCell>{c.vector_rank ?? "—"}</TableCell>
                <TableCell>{score(c.cosine_similarity)}</TableCell>
                <TableCell>{c.lexical_rank ?? "—"}</TableCell>
                <TableCell>{score(c.bm25_score)}</TableCell>
                <TableCell>{score(c.rrf_score)}</TableCell>
                <TableCell>{c.final_rank}</TableCell>
                <TableCell>
                  {c.included_in_context === true
                    ? "Yes"
                    : c.included_in_context === false
                      ? "No"
                      : "Not dispatched"}
                  {!c.selected ? " · Outside Final Top K" : ""}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  );
}
