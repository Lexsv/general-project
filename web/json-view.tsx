import { Box } from "@mui/material";

const editorColors = {
  key: "#075985",
  string: "#166534",
  number: "#92400e",
  boolean: "#1d4ed8",
  null: "#7e22ce",
  punctuation: "#475569",
};
function editorLine(line: string) {
  const result = [];
  let end = 0;
  for (const match of line.matchAll(
    /"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b|[{}\[\],:]/g,
  )) {
    const start = match.index,
      token = match[0];
    result.push(line.slice(end, start));
    const kind = token.startsWith('"')
      ? /^\s*:/.test(line.slice(start + token.length))
        ? "key"
        : "string"
      : token === "null"
        ? "null"
        : token === "true" || token === "false"
          ? "boolean"
          : /^-?\d/.test(token)
            ? "number"
            : "punctuation";
    result.push(
      <span
        key={start}
        data-json-token={kind}
        style={{ color: editorColors[kind] }}
      >
        {token}
      </span>,
    );
    end = start + token.length;
  }
  result.push(line.slice(end));
  return result;
}

// Keep small records in an array on one line, as in the journal reference.
// JSON.stringify handles escaping; tokens are always rendered as React text.
function journalJson(value: unknown, depth = 0, arrayEntry = false): string {
  if (value === null || typeof value !== "object")
    return JSON.stringify(value) ?? "";
  const pad = "  ".repeat(depth);
  const array = Array.isArray(value);
  const entries = Object.entries(value);
  const [open, close] = array ? ["[", "]"] : ["{", "}"];
  if (!entries.length) return open + close;
  const parts = entries.map(
    ([key, item]) =>
      (array ? "" : JSON.stringify(key) + ": ") +
      journalJson(item, depth + 1, array),
  );
  if (
    arrayEntry &&
    !array &&
    entries.every(([, v]) => v === null || typeof v !== "object")
  ) {
    const line = "{ " + parts.join(", ") + " }";
    if (line.length <= 100) return line;
  }
  return (
    open +
    "\n" +
    parts.map((p) => pad + "  " + p).join(",\n") +
    "\n" +
    pad +
    close
  );
}

export function JsonView({
  value,
  journal = false,
  editor = false,
}: {
  value: unknown;
  journal?: boolean;
  editor?: boolean;
}) {
  const json = journal
    ? journalJson(value)
    : (JSON.stringify(value, null, 2) ?? "");
  if (editor) {
    const lines = json.split("\n");
    return (
      <Box
        component="pre"
        role="region"
        aria-label="JSON viewer"
        tabIndex={0}
        sx={{
          m: 0,
          p: 1.5,
          bgcolor: "#f8fafc",
          color: "#1f2937",
          borderRadius: 1,
          fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace",
          fontSize: 12,
          lineHeight: 1.6,
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          overflowY: "auto",
          overflowX: "hidden",
          maxHeight: 420,
          maxWidth: "100%",
          width: "100%",
          minWidth: 0,
          boxSizing: "border-box",
          "&:focus-visible": {
            outline: 2,
            outlineColor: "primary.main",
            outlineOffset: 2,
          },
        }}
      >
        <Box
          component="code"
          sx={{ display: "block", width: "100%", minWidth: 0, font: "inherit" }}
        >
          {lines.map((line, index) => (
            <Box
              component="span"
              key={index}
              data-json-line
              sx={{
                display: "grid",
                gridTemplateColumns: (theme) => `calc(${String(lines.length).length}ch + ${theme.spacing(1.5)} + 1px) minmax(0,1fr)`,
                alignItems: "start",
                minWidth: 0,
              }}
            >
              <Box
                component="span"
                aria-hidden="true"
                sx={{
                  display: "block",
                  pr: 1.5,
                  textAlign: "right",
                  color: "#64748b",
                  userSelect: "none",
                  fontVariantNumeric: "tabular-nums",
                  alignSelf: "stretch",
                  borderRight: 1,
                  borderColor: "#e2e8f0",
                }}
              >
                {index + 1}
              </Box>
              <Box
                component="span"
                data-json-content
                sx={{
                  display: "block",
                  pl: 1.5,
                  minWidth: 0,
                  whiteSpace: "pre-wrap",
                  overflowWrap: "anywhere",
                }}
              >
                {editorLine(line)}
              </Box>
            </Box>
          ))}
        </Box>
      </Box>
    );
  }
  const tokens = json.split(
    /("(?:\\.|[^"\\])*"\s*:?|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g,
  );
  return (
    <Box
      component="pre"
      sx={{
        m: 0,
        p: 1.5,
        bgcolor: journal ? "secondary.light" : "action.hover",
        borderRadius: 1,
        ...(journal ? { typography: "body2" } : { fontSize: 12 }),
        fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace",
        whiteSpace: "pre",
        overflow: "auto",
        maxHeight: journal ? "48vh" : undefined,
        maxWidth: "100%",
      }}
    >
      {tokens.map((part, i) => (
        <Box
          component="span"
          key={i}
          sx={{
            color:
              i % 2 === 0
                ? "text.primary"
                : part.endsWith(":")
                  ? journal
                    ? "#a80038"
                    : "primary.dark"
                  : part.startsWith('"')
                    ? journal
                      ? "#132e9d"
                      : "success.dark"
                    : journal
                      ? "#006c75"
                      : "secondary.dark",
          }}
        >
          {part}
        </Box>
      ))}
    </Box>
  );
}
