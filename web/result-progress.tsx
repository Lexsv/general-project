import { useEffect, useState } from "react";
import { CircularProgress, Stack, Typography } from "@mui/material";
import { last, type Result } from "../shared/models";
export type PendingRetry = {
  runId: string;
  resultId: string;
  attempt: number;
  startedAt: number;
};
export function activeAttempt(
  result: Pick<Result, "id" | "attempts">,
  pending?: PendingRetry,
) {
  const attempt = last(result.attempts);
  if (attempt?.status === "running")
    return { number: result.attempts.length, startedAt: attempt.startedAt };
  if (
    pending?.resultId === result.id &&
    result.attempts.length < pending.attempt
  )
    return { number: pending.attempt, startedAt: pending.startedAt };
  return undefined;
}
export function ResultProgress({
  result,
  pending,
}: {
  result: Pick<Result, "id" | "attempts">;
  pending?: PendingRetry;
}) {
  const active = activeAttempt(result, pending);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [!!active, active?.startedAt]);
  if (!active) return null;
  return (
    <Stack direction="row" spacing={0.75} alignItems="center" role="status">
      <CircularProgress size={14} aria-label="Request in progress" />
      <Typography variant="caption">
        {active.number > 1 ? "Retrying" : "Running"} · Attempt {active.number} ·{" "}
        {active.startedAt === undefined
          ? "Elapsed N/A"
          : `${Math.max(0, Math.floor((now - active.startedAt) / 1000))} s`}
      </Typography>
    </Stack>
  );
}
