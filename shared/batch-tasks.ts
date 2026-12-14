import type { Run } from "./models";

export type BatchTask = { id: string; version: number; question: string; reference: string; answerFormat?: import("./question-validation").QuestionContract["format"] };

export function saveTask(tasks: readonly BatchTask[], draft: Omit<BatchTask, "id" | "version"> & {id?: string}): BatchTask[] {
  if (!draft.question.trim()) throw new Error("Enter a task.");
  if (!draft.id) return [...tasks, { id: crypto.randomUUID(), version: 1, answerFormat: draft.answerFormat, question: draft.question, reference: draft.reference }];
  return tasks.map((task) => task.id !== draft.id ? task : task.question === draft.question && task.reference === draft.reference && task.answerFormat === draft.answerFormat ? task : { ...task, answerFormat: draft.answerFormat, question: draft.question, reference: draft.reference, version: task.version + 1 });
}

/** Capture the task list once, and await each existing single-task execution in order. */
export async function executeBatch(
  tasks: readonly BatchTask[],
  create: (task: BatchTask) => Run,
  run: (run: Run) => Promise<void>,
  onStart: (run: Run) => void,
  signal?:AbortSignal,
): Promise<void> {
  const snapshot = structuredClone(tasks);
  for (const task of snapshot) {
    if (signal?.aborted) break;
    const current = create(task);
    onStart(current);
    await run(current);
  }
}
