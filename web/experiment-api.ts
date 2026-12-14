import type {
  Experiment,
  ExperimentSummary,
  ExperimentWorkspace,
  StoredExperimentRun,
} from "../shared/experiment-contract";
import type { Run } from "../shared/models";
export async function experimentRequest<T>(
  path = "",
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch("/api/experiments" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Day18-UI": "experiments",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok)
    throw Error(
      response.status === 409
        ? "Experiment changed elsewhere. Keep this tab open and reopen the saved experiment in another tab."
        : "Experiment could not be saved or loaded. Keep this tab open and retry.",
    );
  return response.json();
}
/** Serializes revisioned writes and retains failed checkpoints for explicit save retry. No inference. */
export class ExperimentWriter {
  private queue: Promise<unknown> = Promise.resolve();
  private workspace?: ExperimentWorkspace;
  private pendingRuns = new Map<string, Run>();
  readonly versions = new Map<string, number>();
  revision: number;
  constructor(
    readonly id: string,
    revision: number,
    runs: StoredExperimentRun[] = [],
  ) {
    this.revision = revision;
    runs.forEach((r) => this.versions.set(r.run.id, r.revision));
  }
  get dirty() {
    return !!this.workspace || this.pendingRuns.size > 0;
  }
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.queue.catch(() => {}).then(operation);
    this.queue = task;
    void task.catch(() => {});
    return task;
  }
  saveWorkspace(value: ExperimentWorkspace) {
    const snapshot = structuredClone(value);
    this.workspace = snapshot;
    return this.enqueue(async () => {
      const saved = await experimentRequest<ExperimentSummary>(
        "/" + this.id,
        "PUT",
        { workspace: snapshot, expectedRevision: this.revision },
      );
      this.revision = saved.revision;
      if (this.workspace === snapshot) this.workspace = undefined;
    });
  }
  saveRun(value: Run) {
    const snapshot = structuredClone(value);
    this.pendingRuns.set(value.id, snapshot);
    return this.enqueue(async () => {
      const saved = await experimentRequest<{ revision: number }>(
        "/" + this.id + "/runs/" + value.id,
        "PUT",
        { run: snapshot, expectedRevision: this.versions.get(value.id) ?? 0 },
      );
      this.versions.set(value.id, saved.revision);
      if (this.pendingRuns.get(value.id) === snapshot)
        this.pendingRuns.delete(value.id);
    });
  }
  async retry() {
    const workspace = this.workspace,
      runs = [...this.pendingRuns.values()];
    if (workspace) await this.saveWorkspace(workspace);
    for (const run of runs) await this.saveRun(run);
    await this.queue;
  }
  clearRuns() {
    return this.enqueue(async () => {
      await experimentRequest("/" + this.id + "/runs", "DELETE", {
        expectedRevisions: Object.fromEntries(this.versions),
      });
      this.versions.clear();
      this.pendingRuns.clear();
    });
  }
  deleteRun(id: string) {
    return this.enqueue(async () => {
      const expectedRevision = this.versions.get(id);
      if (expectedRevision === undefined)
        throw Error("Run has not been saved.");
      await experimentRequest("/" + this.id + "/runs/" + id, "DELETE", {
        expectedRevision,
      });
      this.versions.delete(id);
      this.pendingRuns.delete(id);
    });
  }
  async flush() {
    await this.queue;
  }
}
export const listExperiments = () => experimentRequest<ExperimentSummary[]>();
export const openExperiment = (id: string) =>
  experimentRequest<Experiment>("/" + encodeURIComponent(id));
export const defaultExperiment = (workspace: ExperimentWorkspace) =>
  experimentRequest<Experiment>("/default", "POST", { workspace });

/** Restore one editable workspace and project other saved runs without merging persisted records. */
export async function restoreExperimentWorkspace(
  initial: ExperimentWorkspace,
  preferredId = "",
) {
  const summaries = await listExperiments();
  const currentId =
    summaries.find((item) => item.id === preferredId)?.id ?? summaries[0]?.id;
  const current = currentId
    ? await openExperiment(currentId)
    : await defaultExperiment(initial);
  const previous = await Promise.all(
    summaries
      .filter((item) => item.id !== current.id)
      .map((item) => openExperiment(item.id)),
  );
  return {
    current,
    history: previous.flatMap((item) => item.runs.map((saved) => saved.run)),
  };
}
