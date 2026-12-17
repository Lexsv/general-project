import type { Expert, Run, Settings } from "./models";
import type { BatchTask } from "./batch-tasks";
export type ExperimentWorkspace = {
  experts: Expert[];
  tasks: BatchTask[];
  routing?: import("./experiment-routing").ExperimentRouting;
  routingMode?: "manual" | "hybrid" | "budget";
  routingExpertId?: string;
  inactiveIds: string[];
  excludedExpertIds: string[];
  excludedTaskIds: string[];
  runMode: "selected" | "all";
  evaluationCriteria: string;
  generationSettings?: Settings;
  evaluatorSettings?: Settings;
  openAIModel: string;
};
export type ExperimentSummary = {
  id: string;
  name: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
};
export type StoredExperimentRun = { revision: number; run: Run };
export type Experiment = ExperimentSummary & {
  workspace: ExperimentWorkspace;
  runs: StoredExperimentRun[];
};
export const emptyExperimentWorkspace = (): ExperimentWorkspace => ({
  experts: [],
  tasks: [],
  inactiveIds: [],
  excludedExpertIds: [],
  excludedTaskIds: [],
  runMode: "selected",
  evaluationCriteria: "",
  openAIModel: "",
});
/** A stored in-flight checkpoint is evidence of unfinished work, never a restart command. */
export function restoreExperimentRun(source: Run): Run {
  const run = structuredClone(source);
  if (
    run.busy ||
    [...run.results.flatMap((r) => r.attempts), ...run.evaluations].some(
      (a) => a.status === "running",
    )
  ) {
    run.busy = false;
    run.interrupted = true;
    for (const attempt of [
      ...run.results.flatMap((r) => r.attempts),
      ...run.evaluations,
    ])
      if (attempt.status === "running") {
        attempt.status = "incomplete";
        attempt.error =
          "Execution interrupted. Only saved output and metrics are available; inference was not restarted.";
      }
    if (["running", "pending"].includes(run.evaluationStatus))
      run.evaluationStatus = "failed";
  }
  return run;
}

export function beforeDispatch(reason?: string, dispatched?: boolean) {
  return dispatched === false || reason === "cancelled-before-dispatch" ||
    reason === "eligibility-changed-before-dispatch";
}
