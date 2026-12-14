import { memo, useState } from "react";
import { Alert, Button, Card, Stack, Typography } from "@mui/material";
import {
  HistoryExecutionDetails,
  type HistoryNavigation,
  type HistoryRecord,
  SnapshotJson,
} from "./knowledge-history-details";
import { AnswerMarkdown } from "./answer-markdown";
const ConversationMarkdown = memo(AnswerMarkdown);
type ConversationRecord = HistoryRecord;
export function ConversationExecution({
  record,
  label,
  answer = false,
}: {
  record?: ConversationRecord;
  label?: string;
  answer?: boolean;
}) {
  const [navigation, setNavigation] = useState<HistoryNavigation | null>(null);
  const result = record?.result,
    conversation = result?.conversation,
    validation = result?.quotationValidation;
  const open = (tab: number, ref?: string) =>
    setNavigation((previous) => ({
      tab,
      focus: ref ? { ref, request: (previous?.focus?.request ?? 0) + 1 } : null,
    }));
  const titles = Object.fromEntries(
    (validation?.confirmed ?? []).map((quote) => {
      const source = result?.sources?.find((s) => s.ref === quote.ref);
      return [
        quote.ref,
        [
          source?.file_name,
          source?.section,
          quote.text,
          "Literal quotation verified; semantic correctness is not guaranteed",
        ]
          .filter(Boolean)
          .join(" · "),
      ];
    }),
  );
  return (
    <Stack spacing={0.75} sx={{ minWidth: 0 }}>
      {result?.withheld && (
        <Alert severity="info">
          Execution content withheld by session rules. Safe accounting remains
          available.
        </Alert>
      )}
      {answer && (
        <>
          <ConversationMarkdown
            text={result?.answer ?? label ?? ""}
            verifiedRefs={validation?.confirmed.map((q) => q.ref)}
            unverifiedRefs={validation?.unverifiedReferences?.map((q) => q.ref)}
            citationTitles={validation ? titles : undefined}
            onCitation={
              record?.request.enabled ? (ref) => open(4, ref) : undefined
            }
          />
          {result?.citationWarning && (
            <Alert severity="warning">{result.citationWarning}</Alert>
          )}
          {result?.warning && (
            <Alert severity="warning">{result.warning}</Alert>
          )}
          {result?.insufficient && (
            <Typography variant="caption">
              Insufficient evidence in the selected knowledge base.
            </Typography>
          )}
        </>
      )}
      <Button
        size="small"
        sx={{ alignSelf: "flex-start", maxWidth: "100%", textAlign: "left", ...(!record && {visibility:"hidden"}) }}
        onClick={record ? () => open(0) : undefined}
        aria-label={record ? "Execution details for " + record.id : undefined}
      >
        {answer ? "Execution details" : label || "Execution details"}
      </Button>
      {record && <HistoryExecutionDetails
        record={record}
        compactChunks={false}
        navigation={navigation}
        onNavigate={open}
        onClose={() => setNavigation(null)}
        detailsExtra={
          <Card variant="outlined" sx={{ p: 1.5, minWidth: 0, width: "100%" }}>
            <Stack spacing={1}>
              <Typography variant="subtitle2">Conversation context</Typography>
              <Typography sx={{ overflowWrap: "anywhere" }}>
                Original message:{" "}
                {conversation?.originalQuestion ?? record.request.question}
              </Typography>
              <Typography sx={{ overflowWrap: "anywhere" }}>
                Standalone question:{" "}
                {conversation?.standaloneQuestion ?? "Unavailable"}
              </Typography>
              <Typography sx={{ overflowWrap: "anywhere" }}>
                Vector retrieval input:{" "}
                {conversation?.retrievalInputs
                  ? (conversation.retrievalInputs.vector ?? "Not applicable")
                  : "Unavailable"}
              </Typography>
              <Typography sx={{ overflowWrap: "anywhere" }}>
                BM25 retrieval input:{" "}
                {conversation?.retrievalInputs
                  ? (conversation.retrievalInputs.lexical ?? "Not applicable")
                  : "Unavailable"}
              </Typography>
              <Typography variant="body2">
                Reconstruction:{" "}
                {conversation?.reconstruction?.status ?? "Unavailable"} ·{" "}
                {conversation?.reconstruction?.provider ?? "Unavailable"} /{" "}
                {conversation?.reconstruction?.model ?? "Unavailable"}
              </Typography>
              <SnapshotJson
                title="Selected memory for reconstruction"
                snapshot={conversation?.memory}
              />
              <SnapshotJson
                title="Reconstruction usage"
                snapshot={conversation?.reconstruction?.usage}
              />
              <SnapshotJson
                title="Reconstruction Request JSON"
                snapshot={conversation?.reconstruction?.request}
              />
              <SnapshotJson
                title="Reconstruction Response JSON"
                snapshot={conversation?.reconstruction?.response}
              />
              <Typography variant="caption">
                Historical vector visualization unavailable: vector coordinates
                were not captured. The Knowledge Base Explorer remains available for
                the current index.
              </Typography>
            </Stack>
          </Card>
        }
      />}
    </Stack>
  );
}
