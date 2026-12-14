import { palette } from "../shared/theme";
import { useState } from "react";
import {
  Alert,
  Box,
  Button,
  Typography,
} from "@mui/material";
import ContentCopy from "@mui/icons-material/ContentCopy";
import { AnswerMarkdown } from "./answer-markdown";

export function classifyAnswer(text: string): {
  kind: "json" | "markdown" | "plain";
  formatted: string;
} {
  try {
    JSON.parse(text); // Validate only; retain numeric literals, key order and duplicate keys.
    const tokens = text.match(/"(?:\\.|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:]+/g)!;
    let formatted = "",
      depth = 0;
    const line = () => "\n" + "  ".repeat(depth);
    tokens.forEach((token, index) => {
      if (token === "{" || token === "[") {
        formatted += token;
        depth++;
        if (!["}", "]"].includes(tokens[index + 1])) formatted += line();
      } else if (token === "}" || token === "]") {
        depth--;
        if (!["{", "["].includes(tokens[index - 1])) formatted += line();
        formatted += token;
      } else if (token === ",") formatted += token + line();
      else if (token === ":") formatted += ": ";
      else formatted += token;
    });
    return { kind: "json", formatted };
  } catch {
    /* Treat non-JSON as text. */
  }
  const markdown =
    /(^|\n)\s{0,3}(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s?|```|~~~|\|.+\|)|\*\*\S|__\S|\[[^\]]+\]\([^)]+\)|`[^`]+`|(?:^|\s)\*[^*\n]+\*(?:\s|[.,!?]|$)/m.test(
      text,
    );
  return { kind: markdown ? "markdown" : "plain", formatted: text };
}
// Tokenize JSON into React text nodes; no HTML from the response is injected.
function JsonValue({ value }: { value: string }) {
  const pieces = value.split(
    /("(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
  );
  return (
    <>
      {pieces.map((piece, index) => {
        const color = /^"/.test(piece)
          ? pieces[index + 1]?.trimStart().startsWith(":")
            ? palette.primary.dark
            : palette.warning.main
          : /^(?:true|false|null|-?\d)/.test(piece)
            ? palette.primary.main
            : undefined;
        return (
          <span key={index} style={color ? { color } : undefined}>
            {piece}
          </span>
        );
      })}
    </>
  );
}
export function FormattedAnswer({
  text,
  subject = "answer",
}: {
  text: string;
  subject?: "answer" | "question" | "reasoning";
}) {
  const answer = classifyAnswer(text);
  if (answer.kind === "json")
    return (
      <Box
        component="pre"
        aria-label={`Formatted JSON ${subject}`}
        tabIndex={0}
        sx={{
          m: 0,
          p: 1.5,
          bgcolor: "background.default",
          borderRadius: 1,
          overflow: "auto",
          maxWidth: "100%",
          fontSize: "0.875rem",
          fontFamily: "monospace",
          lineHeight: 1.55,
          whiteSpace: "pre",
        }}
      >
        <JsonValue value={answer.formatted} />
      </Box>
    );
  if (answer.kind === "markdown") return <AnswerMarkdown text={text} />;
  return (
    <Typography
      component="div"
      sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
    >
      {text}
    </Typography>
  );
}
export function CopyAnswerButton({
  text,
  subject = "answer",
}: {
  text: string;
  subject?: "answer" | "question" | "reasoning";
}) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  };
  return (
    <Box>
      <Button
        size="small"
        startIcon={<ContentCopy fontSize="small" />}
        onClick={copy}
      >
        Copy {subject}
      </Button>
      {status === "copied" && (
        <Typography role="status" variant="caption">
          Copied
        </Typography>
      )}
      {status === "failed" && (
        <Alert severity="warning">
          Unable to copy. Select and copy the {subject} manually.
        </Alert>
      )}
    </Box>
  );
}
