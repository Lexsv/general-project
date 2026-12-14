import { useMemo, useRef, useState } from "react";
import {
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Stack,
  TextField,
  Typography,
  Paper,
} from "@mui/material";
import ArticleOutlined from "@mui/icons-material/ArticleOutlined";
import PictureAsPdfOutlined from "@mui/icons-material/PictureAsPdfOutlined";
import CodeOutlined from "@mui/icons-material/CodeOutlined";
import DescriptionOutlined from "@mui/icons-material/DescriptionOutlined";
import type { DocumentRecord } from "../shared/knowledge-ingestion";
import type { Strategy, ChunkBatch } from "../shared/knowledge-chunk-config";
import { lifecycle, lexicalAvailable, type IndexState } from "./knowledge-document-state";
export function FileIcon({ doc }: { doc: DocumentRecord }) {
  const Icon =
    doc.file_type === "PDF"
      ? PictureAsPdfOutlined
      : doc.file_type === "Source code"
        ? CodeOutlined
        : doc.file_type === "Markdown"
          ? ArticleOutlined
          : DescriptionOutlined;
  return <Icon fontSize="small" color="action" />;
}
export function DocumentPicker({
  docs,
  strategy,
  batches,
  index,
  selection,
  change,
  disabled,
  retrievalMode = "vector",
  label = "Searchable documents",
}: {
  label?: string;
  docs: DocumentRecord[];
  strategy: Strategy;
  batches: ChunkBatch[];
  index: IndexState;
  selection: string[] | null;
  change: (s: string[] | null) => void;
  disabled: boolean;
  retrievalMode?: "vector" | "lexical" | "hybrid";
}) {
  const [search, setSearch] = useState("");
  const changeRef = useRef(change);
  changeRef.current = change;
  const DropdownPaper = useMemo(() => function DropdownPaper({children,...props}: React.ComponentProps<typeof Paper>) {
    const controls = <Stack direction="row" onMouseDown={e=>e.preventDefault()}><Button onClick={()=>changeRef.current(null)}>Select all</Button><Button onClick={()=>changeRef.current([])}>Clear selection</Button></Stack>;
    return <Paper {...props}>{controls}{children}{controls}</Paper>;
  }, []);
  const life = (d: DocumentRecord) => retrievalMode !== "vector"
    ? {available: lexicalAvailable(d,strategy,batches),state: lexicalAvailable(d,strategy,batches) ? "Approved for lexical retrieval" : lifecycle(d,strategy,batches,index).state}
    : lifecycle(d, strategy, batches, index);
  const available = docs.filter((d) => life(d).available);
  const selected = available.filter(
    (d) => selection === null || selection.includes(d.document_id),
  );
  const unavailable = docs.filter(
    (d) => selection?.includes(d.document_id) && !life(d).available,
  );
  return (
    <Stack spacing={0.5}>
      <Autocomplete
        multiple
        slots={{paper: DropdownPaper}}
        disableCloseOnSelect
        disabled={disabled}
        inputValue={search}
        onInputChange={(_, v, reason) => {
          if (reason === "input" || reason === "clear") setSearch(v);
        }}
        onClose={() => setSearch("")}
        options={docs}
        value={selected}
        isOptionEqualToValue={(d, v) => d.document_id === v.document_id}
        getOptionLabel={(d) => d.file_name}
        getOptionDisabled={(d) => !life(d).available}
        onChange={(_, v) => {
          setSearch("");
          change(v.map((d) => d.document_id));
        }}
        renderTags={() => (
          <Typography variant="body2" sx={{ mx: 0.5 }}>
            {selection === null
              ? retrievalMode !== "vector" ? "All approved documents" : "All indexed documents"
              : selected.length + " selected"}
          </Typography>
        )}
        renderInput={(p) => (
          <TextField
            {...p}
            label={label}
            placeholder="Search by filename"
          />
        )}
        renderOption={(props, d, { selected }) => {
          const { key, ...li } = props;
          const st = life(d);
          return (
            <li key={key} {...li}>
              <Checkbox checked={selected} size="small" />
              <FileIcon doc={d} />
              <Box sx={{ ml: 1 }}>
                <Typography variant="body2">{d.file_name}</Typography>
                <Typography variant="caption">
                  {strategy} ·{" "}
                  {d.processing_status === "Ready"
                    ? st.state
                    : d.processing_status}
                </Typography>
              </Box>
            </li>
          );
        }}
      />
      <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1}>
        <Typography variant="caption">
          {docs.length} total · {available.length} {retrievalMode !== "vector" ? "approved" : "indexed"} · {selected.length}{" "}
          selected
        </Typography>
      </Stack>
      {!!unavailable.length && (
        <Typography variant="caption" color="warning.dark">
          Unavailable for {strategy}:{" "}
          {unavailable.map((d) => d.file_name).join(", ")}
        </Typography>
      )}
    </Stack>
  );
}
