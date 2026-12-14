import { capturedAnswer, capturedThinking, outputLimitDiagnostic, outputLimitExplanation } from "../shared/completion-diagnostic";
import { SnapshotJson } from "./knowledge-snapshot-json";
import { missingExecutionEvidence } from "../shared/execution-evidence";
import { ResultProgress, activeAttempt, type PendingRetry } from "./result-progress";
import { experimentCost, formatCost } from "../shared/request-cost";
import { retryCredentialReason } from "./interaction-safety";
import { configurationProblem } from "./engine";
import type { ProviderRegistry } from "../shared/provider-registry";
import { useState } from "react";
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  LinearProgress,
  MenuItem,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from "@mui/material";
import DeleteOutline from "@mui/icons-material/DeleteOutline";
import { technicalStatus, timeoutExplanation } from "../shared/result-status";
import Close from "@mui/icons-material/Close";
import ExpandMore from "@mui/icons-material/ExpandMore";
import {
  last,
  evaluationRequested,
  type Judgment,
  type Attempt,
  type Result,
  type Run,
  type Verdict,
} from "../shared/models";
import { statusLabel } from "./labels";
import { ExpertRoleLabel } from "./expert-role-label";
import {
  technicalExplanation,
  verdictExplanation,
} from "../shared/result-explanations";
import { ResultBadge } from "./result-badge";
import { FormattedAnswer, CopyAnswerButton } from "./answer-dialog";
import { ExecutionParametersReport } from "./execution-parameters-report";
import {
  ResultMetadata,
  resultMetadataRows,
  resultHeadingStyle,
} from "./result-metadata";

const fullText = {
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
  minWidth: 0,
} as const;
const visibleFocus = {
  "&:focus-visible, &.Mui-focusVisible": {
    outline: "2px solid",
    outlineColor: "primary.dark",
    outlineOffset: 3,
  },
};

function AttemptError({
  attempt,
  result,
}: {
  attempt: Attempt;
  result: Result;
}) {
  if (outputLimitDiagnostic(attempt)) return <Alert severity="warning" sx={{ my: 1 }}>
    {outputLimitExplanation(capturedAnswer(attempt))}
  </Alert>;
  if (technicalStatus(attempt) === "timed-out" && !attempt.failure)
    return (
      <Alert severity="warning" sx={{ my: 1 }}>
        {timeoutExplanation}
        {attempt.error && (
          <Typography variant="body2">{attempt.error}</Typography>
        )}
      </Alert>
    );
  if (!attempt.error && !attempt.failure) return null;
  if (!attempt.failure)
    return (
      <Alert severity="error" sx={{ my: 1, overflowWrap: "anywhere" }}>
        {attempt.error}
      </Alert>
    );
  const failure = attempt.failure;
  return (
    <Box sx={{ minWidth: 0 }}>
      <Alert
        severity={
          technicalStatus(attempt) === "timed-out" ? "warning" : "error"
        }
        sx={{ overflowWrap: "anywhere" }}
      >
        {technicalStatus(attempt) === "timed-out"
          ? timeoutExplanation
          : failure.summary}
      </Alert>
      <Accordion disableGutters elevation={0}>
        <AccordionSummary expandIcon={<ExpandMore />}>
          <Typography variant="body2">Technical details</Typography>
        </AccordionSummary>
        <AccordionDetails>
          <Stack spacing={0.5} sx={{ overflowWrap: "anywhere" }}>
            {technicalStatus(attempt) === "timed-out" && (
              <Typography variant="body2">
                Diagnostic: {failure.summary}
              </Typography>
            )}
            {attempt.error && attempt.error !== failure.summary && (
              <Typography variant="body2">Details: {attempt.error}</Typography>
            )}
            <Typography variant="body2">
              Provider: {result.expert.provider || "Not available"}
            </Typography>
            <Typography variant="body2">
              Model:{" "}
              {attempt.actualModel || result.expert.model || "Not available"}
            </Typography>
            <Typography variant="body2">
              Category: {failure.category.replaceAll("_", " ")}
            </Typography>
            {failure.httpStatus !== undefined && (
              <Typography variant="body2">
                HTTP status: {failure.httpStatus}
              </Typography>
            )}
            {failure.retryAfter && (
              <Typography variant="body2">
                Retry-After: {failure.retryAfter}
              </Typography>
            )}
            {failure.providerMessage && (
              <Typography variant="body2">
                Provider message: {failure.providerMessage}
              </Typography>
            )}
          </Stack>
        </AccordionDetails>
      </Accordion>
    </Box>
  );
}

function AttemptThinking({ attempt }: { attempt?: Attempt }) {
  const thinking = capturedThinking(attempt);
  if (!thinking) return null;
  return <Accordion defaultExpanded={false} disableGutters elevation={0}>
    <AccordionSummary expandIcon={<ExpandMore />}>
      <Typography variant="subtitle2" sx={resultHeadingStyle}>Thinking / Reasoning</Typography>
    </AccordionSummary>
    <AccordionDetails>
      <CopyAnswerButton text={thinking} subject="reasoning" />
      <FormattedAnswer text={thinking} subject="reasoning" />
      <Typography variant="caption" color="text.secondary">Provider-returned content from the bounded execution capture.</Typography>
    </AccordionDetails>
  </Accordion>;
}

function AttemptEvidence({ attempt }: { attempt?: Attempt }) {
  return <Stack spacing={1}>
    <SnapshotJson title="Request" snapshot={attempt?.evidence?.request} missingText={missingExecutionEvidence} />
    <SnapshotJson title="Response" snapshot={attempt?.evidence?.response} missingText={missingExecutionEvidence} />
  </Stack>;
}
function AttemptHistory({ result }: { result: Result }) {
  if (result.attempts.length <= 1) return null;
  const current = last(result.attempts)!;
  return (
    <Accordion defaultExpanded={false} disableGutters elevation={0}>
      <AccordionSummary expandIcon={<ExpandMore />}>
        <Typography
          component="span"
          variant="subtitle1"
          sx={resultHeadingStyle}
        >
          Attempt history · {result.attempts.length}
        </Typography>
      </AccordionSummary>
      <AccordionDetails>
        <Stack spacing={1}>
          <Typography variant="body2" color="text.secondary">
            Attempt {result.attempts.length} is shown in the main summary above.
          </Typography>
          {result.attempts.slice(0, -1).map((attempt, index) => (
            <Paper
              key={attempt.id}
              variant="outlined"
              sx={{ p: 1, minWidth: 0 }}
            >
              <Typography
                variant="subtitle2"
                sx={{ ...resultHeadingStyle, mb: 1 }}
              >
                Attempt {index + 1} · <ResultBadge value={technicalStatus(attempt)} explanation={technicalExplanation(attempt)} />
              </Typography>
              <ResultMetadata
                result={result}
                attempt={attempt}
                includeTotals={false}
                showConfiguration={
                  JSON.stringify(
                    resultMetadataRows(result, attempt, false).settings,
                  ) !==
                  JSON.stringify(
                    resultMetadataRows(result, current, false).settings,
                  )
                }
                labelPrefix={`Attempt ${index + 1}`}
              />
              {JSON.stringify(attempt.executionParameters) !==
              JSON.stringify(current.executionParameters) ? (
                <Box sx={{ mt: 1 }}>
                  <ExecutionParametersReport
                    parameters={attempt.executionParameters}
                  />
                </Box>
              ) : (
                <Typography variant="caption" color="text.secondary">
                  API parameters match the current attempt.
                </Typography>
              )}
              <AttemptError attempt={attempt} result={result} />
              {capturedAnswer(attempt) && (
                <Accordion disableGutters elevation={0}>
                  <AccordionSummary expandIcon={<ExpandMore />}>
                    <Typography variant="body2">Attempt answer</Typography>
                  </AccordionSummary>
                  <AccordionDetails>
                    <CopyAnswerButton text={capturedAnswer(attempt)} />
                    <FormattedAnswer text={capturedAnswer(attempt)} />
                  </AccordionDetails>
                </Accordion>
              )}
              <AttemptThinking attempt={attempt} />
              <AttemptEvidence attempt={attempt} />
              {attempt.manual && (
                <Typography variant="body2">
                  Manual verdict: {statusLabel(attempt.manual)}
                </Typography>
              )}
            </Paper>
          ))}
        </Stack>
      </AccordionDetails>
    </Accordion>
  );
}

export function ParticipantDetails({
  run,
  result,
  judgment,
  disabled,
  refresh,
  retry,
  retryReason,
  pendingRetry,
}: {
  run: Run;
  result: Result;
  judgment?: Judgment;
  disabled: boolean;
  refresh: () => void;
  retry: () => void;
  retryReason?: string;
  pendingRetry?: PendingRetry;
}) {
  const attempt = last(result.attempts);
  return (
    <Stack spacing={1.5} sx={{ minWidth: 0 }}>
      <Stack
        direction="row"
        spacing={0.75}
        flexWrap="wrap"
        alignItems="center"
        sx={{ alignSelf: "flex-start", rowGap: 0.75 }}
        aria-label="Result status"
      >
        {activeAttempt(result, pendingRetry) ? <ResultProgress result={result} pending={pendingRetry} /> : <ResultBadge
          value={technicalStatus(attempt)}
          explanation={technicalExplanation(attempt)}
        />}
        {attempt?.status === "succeeded" && attempt.manual && (
          <ResultBadge
            manual
            value={attempt.manual}
            explanation="Manual assessment; independent of technical execution status."
          />
        )}
        {(attempt?.status !== "succeeded" || !attempt.manual) && (
          <ResultBadge
            automated
            value={
              attempt?.status !== "succeeded"
                ? "Not evaluated"
                : (judgment?.verdict ??
                  (["stale", "pending", "running"].includes(
                    run.evaluationStatus,
                  ) && evaluationRequested(run)
                    ? run.evaluationStatus
                    : "Not evaluated"))
            }
            explanation={verdictExplanation(run.evaluationStatus, judgment)}
          />
        )}
      </Stack>
      <Box
        component="section"
        aria-label="Question"
        sx={{
          minWidth: 0,
          p: 1.5,
          bgcolor: "background.default",
          borderRadius: 1,
        }}
      >
        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          sx={{ mb: 0.5 }}
        >
          <Typography
            variant="subtitle1"
            component="h3"
            sx={resultHeadingStyle}
          >
            Question
          </Typography>
          <CopyAnswerButton text={run.snapshot.question} subject="question" />
        </Stack>
        <FormattedAnswer text={run.snapshot.question} subject="question" />
      </Box>
      <Box component="section" sx={{ minWidth: 0 }}>
        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          sx={{ mb: 0.5 }}
        >
          <Typography
            variant="subtitle1"
            component="h3"
            sx={resultHeadingStyle}
          >
            Full answer
          </Typography>
          {capturedAnswer(attempt) && <CopyAnswerButton text={capturedAnswer(attempt)} />}
        </Stack>
        {attempt && <AttemptError attempt={attempt} result={result} />}
        {capturedAnswer(attempt) ? (
          <FormattedAnswer text={capturedAnswer(attempt)} />
        ) : (
          <Typography>No answer available.</Typography>
        )}
      </Box>
      <AttemptThinking attempt={attempt} />
      <Accordion disableGutters elevation={0} defaultExpanded={false}>
        <AccordionSummary expandIcon={<ExpandMore />}>
          <Typography variant="subtitle2" sx={resultHeadingStyle}>
            Captured role prompt
          </Typography>
        </AccordionSummary>
        <AccordionDetails>
          <Typography sx={fullText}>{result.expert.rolePrompt}</Typography>
        </AccordionDetails>
      </Accordion>
      <Box component="section" sx={{ minWidth: 0 }}>
        <Typography
          variant="subtitle1"
          component="h3"
          sx={{ ...resultHeadingStyle, mb: 1 }}
        >
          Model and captured execution settings
        </Typography>
        <ResultMetadata
          result={result}
          attempt={attempt}
          includeTotals={result.attempts.length > 1}
        />
      </Box>
      <ExecutionParametersReport parameters={attempt?.executionParameters} />
      {(evaluationRequested(run) || attempt?.status !== "succeeded") && (
        <Box component="section" sx={{ minWidth: 0 }}>
          <Typography
            variant="subtitle1"
            component="h3"
            sx={{ ...resultHeadingStyle, mb: 1 }}
          >
            AI evaluation
          </Typography>
          {run.evaluationStatus === "stale" && (
            <Alert severity="info">
              Previous AI evaluations are stale while the participant retry is
              pending.
            </Alert>
          )}
          {run.evaluationStatus === "running" && (
            <Alert severity="info">
              Evaluation is in progress. Previous AI verdicts are not current.
            </Alert>
          )}
          {run.evaluationStatus === "failed" && (
            <Alert severity="warning">
              Evaluation failed. Previous AI verdicts are not current; answers
              are preserved.
            </Alert>
          )}
          <Typography sx={{ overflowWrap: "anywhere" }}>
            {judgment
              ? `${statusLabel(judgment.verdict)} — ${judgment.explanation}`
              : "No current evaluation."}
          </Typography>
          {attempt?.status === "succeeded" && (
            <TextField
              select
              label="Manual verdict override (this answer attempt)"
              disabled={disabled}
              sx={{ mt: 2 }}
              value={attempt.manual || "none"}
              onChange={(event) => {
                attempt.manual = (
                  event.target.value === "none" ? undefined : event.target.value
                ) as Verdict | undefined;
                refresh();
              }}
            >
              <MenuItem value="none">No manual override</MenuItem>
              {["correct", "incorrect", "unable_to_assess"].map((verdict) => (
                <MenuItem key={verdict} value={verdict}>
                  {statusLabel(verdict)}
                </MenuItem>
              ))}
            </TextField>
          )}
        </Box>
      )}
      {attempt &&
        attempt.status !== "succeeded" &&
        attempt.status !== "running" && (
          <Box>
            <Button
              variant="outlined"
              disabled={disabled || !!retryReason}
              onClick={retry}
            >
              Retry this participant
            </Button>
            {retryReason && (
              <Typography variant="body2" role="status">
                {retryReason}
              </Typography>
            )}
          </Box>
        )}
      <AttemptHistory result={result} />
      <AttemptEvidence attempt={attempt} />
    </Stack>
  );
}

export function RunView({
  run,
  disabled,
  refresh,
  retry,
  retryEvaluation,
  credential,
  registry,
  resultIds,
  onDelete,
  historical = false,
  pendingRetry,
  onDetailsOpen,
}: {
  historical?: boolean;
  pendingRetry?: PendingRetry;
  onDetailsOpen?: (open: boolean) => void;
  resultIds?: string[];
  onDelete?: () => void;
  run: Run;
  disabled: boolean;
  refresh: () => void;
  retry: (index: number) => void;
  retryEvaluation: () => void;
  credential?: ((provider: string) => string) & {
    saved?: (provider: string) => boolean;
  };
  registry?: ProviderRegistry;
}) {
  const currentPolicy =
    run.snapshot.validationPolicy !== "historical-openai-v0";
  const evaluatorRetryReason =
    (registry && currentPolicy
      ? configurationProblem(
          registry,
          run.snapshot.evaluator,
          "Evaluator",
          true,
        )
      : undefined) ||
    (credential
      ? retryCredentialReason(run.snapshot.evaluator.provider, credential)
      : undefined);
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
  const selectedIndex = run.results.findIndex(
    (result) => result.id === selectedResultId,
  );
  const selected = run.results[selectedIndex];
  const completed = run.results.filter(
    (result) =>
      last(result.attempts) && last(result.attempts)!.status !== "running",
  ).length;
  const succeeded = run.results.filter(
    (result) => last(result.attempts)?.status === "succeeded",
  ).length;
  const currentEvaluation =
    run.evaluationStatus === "completed" ? last(run.evaluations) : undefined;
  const dialogTitleId = `result-dialog-title-${run.id}`;
  const costTotal = experimentCost(run);
  return (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      <Stack
        direction="row"
        alignItems="baseline"
        spacing={1.5}
        flexWrap="wrap"
      >
        <Typography
          variant="subtitle1"
          fontWeight={700}
          component="h3"
          title={run.id}
        >
          Run {run.id.slice(0, 8)}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {new Date(run.started).toLocaleString("en-US")}
        </Typography>
        {onDelete && (
          <IconButton
            size="small"
            aria-label="Delete run"
            color="error"
            disabled={run.busy || disabled}
            onClick={onDelete}
            sx={{ ml: "auto !important" }}
          >
            <DeleteOutline fontSize="small" />
          </IconButton>
        )}
      </Stack>
      {historical && (
        <Typography component="div" variant="caption" color="text.secondary">
          Saved history · read-only
        </Typography>
      )}
      {run.snapshot.batchTask && (
        <Typography variant="caption" color="text.secondary">
          Task version {run.snapshot.batchTask.version}
        </Typography>
      )}
      {run.interrupted && (
        <Alert severity="warning" sx={{ my: 1 }}>
          Execution was interrupted. Saved results are preserved; inference has
          not been restarted.
        </Alert>
      )}
      <Typography
        variant="body2"
        color="text.secondary"
        sx={{
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          fontWeight: 400,
          mt: 0.5,
        }}
      >
        {run.snapshot.question}
      </Typography>
      <Box role="status" aria-live="polite" my={1}>
        <Typography variant="body2">
          {completed} of {run.results.length} finished · {succeeded} succeeded ·
          Evaluation: {statusLabel(run.evaluationStatus)}
        </Typography>
        {run.busy && (
          <LinearProgress
            aria-label="Participant operations finished"
            variant="determinate"
            value={(100 * completed) / run.results.length}
            sx={{ mt: 1 }}
          />
        )}
      </Box>
      {completed > succeeded && (
        <Alert severity="warning" sx={{ mb: 1 }}>
          {succeeded > 0 ? "Partial failure" : "Unsuccessful results"}:{" "}
          {completed - succeeded} participants did not produce a complete
          answer. Successful answers are preserved.
        </Alert>
      )}
      {run.evaluationStatus === "skipped" && (
        <Alert severity="info">No successful answers to evaluate</Alert>
      )}
      {run.evaluationStatus === "stale" && (
        <Alert severity="info">
          Previous AI evaluations are stale while the participant retry is
          pending.
        </Alert>
      )}
      {run.evaluationStatus === "failed" && (
        <Alert
          severity="error"
          action={
            <Button
              disabled={disabled || !!evaluatorRetryReason}
              onClick={retryEvaluation}
            >
              Retry evaluation
            </Button>
          }
        >
          {last(run.evaluations)?.error || "Evaluation failed"}. Answers saved;
          previous verdicts are not current.
          {evaluatorRetryReason && (
            <Typography variant="body2">{evaluatorRetryReason}</Typography>
          )}
        </Alert>
      )}
      <TableContainer sx={{ mt: 1 }}>
        <Table
          size="small"
          aria-label="Participant results"
          sx={{
            tableLayout: "fixed",
            width: "100%",
            "& th, & td": {
              px: { xs: 0.75, sm: 1.5 },
              py: 0.75,
              fontSize: { xs: 12, sm: 14 },
              textAlign: "left",
              verticalAlign: "middle",
              overflowWrap: "anywhere",
            },
            "& thead th": {
              fontWeight: 700,
              color: "primary.dark",
              bgcolor: "action.hover",
              whiteSpace: "nowrap",
            },
            "& tbody tr:last-child td": { borderBottom: 0 },
            "& col:nth-of-type(1)": { width: { xs: "auto", sm: "40%" } },
            "& col:nth-of-type(2)": { width: { xs: 90, sm: "34%" } },
            "& col:nth-of-type(3)": { width: { xs: 90, sm: "26%" } },
          }}
        >
          <colgroup>
            <col />
            <col />
            <col />
          </colgroup>
          <TableHead>
            <TableRow>
              {["Expert", "Actual model", "Status"].map((label) => (
                <TableCell key={label}>{label}</TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {run.results
              .filter((result) => !resultIds || resultIds.includes(result.id))
              .map((result) => {
                const attempt = last(result.attempts);
                return (
                  <TableRow
                    key={result.id}
                    hover
                    tabIndex={0}
                    aria-label={`View result for ${result.expert.name}`}
                    aria-haspopup="dialog"
                    onKeyDown={(event) => {
                      if (
                        event.target === event.currentTarget &&
                        (event.key === "Enter" || event.key === " ")
                      ) {
                        event.preventDefault();
                        setSelectedResultId(result.id); onDetailsOpen?.(true);
                      }
                    }}
                    onClick={() => {setSelectedResultId(result.id); onDetailsOpen?.(true);}}
                    sx={{
                      cursor: "pointer",
                      ...visibleFocus,
                      outlineOffset: -2,
                      "&:focus-within": { bgcolor: "action.hover" },
                    }}
                  >
                    <TableCell>
                      <Typography variant="body2" fontWeight={600}>
                        {result.expert.name}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      {attempt?.actualModel || "Not available"}
                    </TableCell>
                    <TableCell>
                      {activeAttempt(result, pendingRetry) ? <ResultProgress result={result} pending={pendingRetry} /> : <ResultBadge
                        value={technicalStatus(attempt)}
                        explanation={technicalExplanation(attempt)}
                      />}
                    </TableCell>
                  </TableRow>
                );
              })}
          </TableBody>
        </Table>
      </TableContainer>
      <Typography variant="body2" sx={{ mt: 1.5, overflowWrap: "anywhere" }}>
        Total experiment cost:{" "}
        {costTotal.known
          ? `${costTotal.estimated ? "~" : ""}${formatCost(costTotal.amount)}`
          : costTotal.notApplicable && !costTotal.missing.length
            ? "N/A"
            : "Not available"}
        {costTotal.missing.length > 0 &&
          ` (partial; unavailable: ${costTotal.missing.join(", ")})`}
        {costTotal.estimated &&
          " · Includes catalog estimates; historical rates or cache pricing may differ"}
      </Typography>
      <Dialog
        open={!!selected}
        onClose={() => {setSelectedResultId(null); onDetailsOpen?.(false);}}
        aria-labelledby={dialogTitleId}
        fullWidth
        maxWidth="md"
        scroll="paper"
        slotProps={{
          paper: {
            sx: {
              m: { xs: 1, sm: 4 },
              width: { xs: "calc(100% - 16px)", sm: "calc(100% - 64px)" },
              maxHeight: "calc(100% - 32px)",
            },
          },
        }}
      >
        <DialogTitle
          id={dialogTitleId}
          sx={{ display: "flex", alignItems: "center", gap: 1 }}
        >
          <Box
            component="span"
            sx={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}
          >
            {selected?.expert.name} — Result details
            <ExpertRoleLabel roleLabel={selected?.expert.roleLabel} />
          </Box>
          <IconButton
            autoFocus
            aria-label="Close participant details"
            onClick={() => {setSelectedResultId(null); onDetailsOpen?.(false);}}
          >
            <Close />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers sx={{ minWidth: 0 }}>
          {selected && (
            <ParticipantDetails
              key={selected.id}
              pendingRetry={pendingRetry}
              run={run}
              result={selected}
              judgment={currentEvaluation?.judgments?.find(
                (item) => item.resultId === selected.id,
              )}
              disabled={disabled}
              retryReason={
                (registry && currentPolicy
                  ? configurationProblem(
                      registry,
                      selected.expert,
                      "Expert",
                      false,
                    )
                  : undefined) ||
                (credential
                  ? retryCredentialReason(selected.expert.provider, credential)
                  : undefined)
              }
              refresh={refresh}
              retry={() => retry(selectedIndex)}
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => {setSelectedResultId(null); onDetailsOpen?.(false);}}>Close</Button>
        </DialogActions>
      </Dialog>
    </Paper>
  );
}
