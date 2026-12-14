import {moneyUnits, remainingUsd, unitsToUsd} from "../shared/routing-money";
import { useState } from "react";
import {
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import { formatCost } from "../shared/request-cost";
import type { Attempt, Run } from "../shared/models";
import { strategyNames } from "./routing-settings";
import { seconds } from "./result-format";

const money = (n?: number) => (n === undefined ? "Unknown" : formatCost(n));
const words = (value?: string) => value?.replaceAll("-", " ") ?? "Unknown";
function total(attempts: Attempt[], get: (a: Attempt) => number | undefined) {
  let sum = 0;
  for (const a of attempts) {
    const n = get(a);
    if (n === undefined) return undefined;
    sum += n;
  }
  return sum;
}
function charge(a: Attempt) {
  return a.cost?.usd ?? (a.route?.quote.usd === 0 ? 0 : undefined);
}
export function RoutedResult({
  run,
  onDelete,
  onDetailsOpen,
}: {
  run: Run;
  onDelete?: () => void;
  onDetailsOpen?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const show = (v: boolean) => {
    setOpen(v);
    onDetailsOpen?.(v);
  };
  const { config } = run.snapshot.routing!;
  const attempts = run.results
    .flatMap((r) => r.attempts)
    .filter(
      (a) =>
        ![
          "cancelled-before-dispatch",
          "eligibility-changed-before-dispatch",
        ].includes(a.route?.reason ?? ""),
    );
  const final = attempts.at(-1),
    decisions = run.routingResult?.decisions ?? [];
  const label = (a?: Attempt) => a?.actualModel || a?.route?.model || "None";
  const source = attempts.map(
    (a) =>
      a.cost?.source ?? (charge(a) === 0 ? "local / zero charge" : "unknown"),
  );
  const charges = attempts.map(charge);
  const observed = charges.every((n): n is number => n !== undefined) ? unitsToUsd(charges.reduce((sum,n)=>sum+moneyUnits(n),0n)) : undefined;
  const consumed = run.routingResult?.batchConsumed;
  const outcome = run.interrupted
    ? "Interrupted"
    : run.busy
      ? "Running"
      : words(run.routingResult?.reason);
  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
        <Typography variant="subtitle1" component="h3">
          {run.snapshot.question}
        </Typography>
        <Chip size="small" label={strategyNames[config.mode]} />
      </Stack>
      <Typography variant="body2">
        {label(final)} · {attempts.length}{" "}
        {attempts.length === 1 ? "attempt" : "attempts"} ·{" "}
        {final?.route?.check?.correctness ?? "Unassessed"} · {outcome}
      </Typography>
      <Button size="small" onClick={() => show(true)}>
        Routing details
      </Button>
      {onDelete && (
        <Button
          size="small"
          disabled={run.busy}
          color="error"
          onClick={onDelete}
        >
          Delete run
        </Button>
      )}
      <Dialog
        open={open}
        onClose={() => show(false)}
        fullWidth
        maxWidth="md"
        aria-labelledby={"routing-" + run.id}
      >
        <DialogTitle id={"routing-" + run.id}>
          {strategyNames[config.mode]} routing details
        </DialogTitle>
        <DialogContent dividers>
          <Stack spacing={1.5}>
            <Typography variant="subtitle1">{run.snapshot.question}</Typography>
            <Typography variant="body2">
              {config.mode === "hybrid" ? "Preferred" : "Initially selected"}{" "}
              model ·{" "}
              {config.mode === "hybrid"
                ? config.primary.model
                : (decisions.find((d) => d.action === "dispatch")?.model ??
                  "None")}
              <br />
              First executed · {label(attempts[0])}
              <br />
              Final model · {label(final)}
              <br />
              Outcome · {outcome} ·{" "}
              {final?.route?.check?.completeness ?? "Unknown completeness"}
            </Typography>
            <Typography variant="body2">
              Input tokens ·{" "}
              {total(attempts, (a) => a.usage?.input) ?? "Unknown"}　 Output
              tokens · {total(attempts, (a) => a.usage?.output) ?? "Unknown"}
              <br />
              Observed cost · {money(observed)} (
              {[...new Set(source)].join(", ") || "no requests"})<br />
              Elapsed time ·{" "}
              {run.ended === undefined
                ? "Unknown"
                : seconds(run.ended - run.started)}
            </Typography>
            {(config.maxCostUsd !== undefined ||
              config.maxTotalTokens !== undefined) && (
              <>
                <Divider />
                <Typography variant="subtitle2">
                  Batch budget after this question
                </Typography>
                <Typography variant="body2">
                  {config.maxCostUsd !== undefined && (
                    <>
                      Cost cap · {money(config.maxCostUsd)}　 Accounted ·{" "}
                      {money(consumed?.usd)}　 Estimated remaining ·{" "}
                      {money(
                        consumed?.usd === undefined
                          ? undefined
                          : remainingUsd(config.maxCostUsd, consumed.usd),
                      )}
                      <br />
                    </>
                  )}
                  {config.maxTotalTokens !== undefined && (
                    <>
                      Token cap · {config.maxTotalTokens}　 Accounted ·{" "}
                      {consumed?.tokens ?? "Unknown"}　 Remaining ·{" "}
                      {consumed
                        ? Math.max(0, config.maxTotalTokens - consumed.tokens)
                        : "Unknown"}
                      <br />
                    </>
                  )}
                  Known receipt costs · {money(consumed?.observedUsd)}{" "}
                  {consumed?.partialReceipts && "(partial)"}
                  <br />
                  Unconfirmed batch exposure · {money(consumed?.exposureUsd)}
                </Typography>
              </>
            )}
            <Divider />
            <Typography variant="subtitle2">Routing decisions</Typography>
            {decisions.map((d, i) => (
              <Typography key={i} variant="body2">
                {words(d.action)} · {d.model} ({d.provider}) · {words(d.reason)}
              </Typography>
            ))}
            {attempts.map((a, i) => (
              <Stack key={a.id} spacing={0.5}>
                <Divider />
                <Typography variant="subtitle2">
                  Attempt {i + 1} · {label(a)} ({a.route?.provider})
                </Typography>
                <Typography variant="body2">
                  {words(a.status)} · {words(a.route?.reason)} · {seconds(a.ms)}
                  <br />
                  Answer · {a.route?.check?.correctness ?? "Unassessed"}　
                  Format · {a.route?.check?.format ?? "Unknown"}　 Completion ·{" "}
                  {a.route?.check?.completeness ?? "Unknown"}
                  <br />
                  Expected answer · {run.snapshot.reference}
                  <br />
                  Input / output tokens · {a.usage?.input ?? "Unknown"} /{" "}
                  {a.usage?.output ?? "Unknown"}
                  <br />
                  Estimate · {money(a.route?.quote.usd)}　 Observed ·{" "}
                  {money(charge(a))} ({source[i]})
                </Typography>
                <Typography variant="caption">Actual response</Typography>
                <Typography
                  variant="body2"
                  sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                >
                  {a.text || "No response received"}
                </Typography>
                <details>
                  <summary>Effective model parameters</summary>
                  <pre
                    style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                  >
                    {JSON.stringify(a.route?.effective, null, 2)}
                  </pre>
                </details>
              </Stack>
            ))}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => show(false)}>Close</Button>
        </DialogActions>
      </Dialog>
    </Paper>
  );
}
