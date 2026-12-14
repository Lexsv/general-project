import {
  aiConfigurationRoute,
  aiConfigurationSchemaVersion,
  parseAiAssignments,
  type AiComponentId,
  type AiConfiguration,
  type AiModelAssignment,
} from "../shared/ai-configuration-contract";

export class AiConfigurationRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly componentId?: string,
  ) {
    super(message);
  }
}

export type AiConfigurationChange =
  | {
      action: "applyComponent";
      expectedRevision: number;
      id: AiComponentId;
      assignment: AiModelAssignment;
    }
  | { action: "restoreComponent"; expectedRevision: number; id: AiComponentId }
  | { action: "restore"; expectedRevision: number };

export async function requestAiConfiguration(
  change?: AiConfigurationChange,
): Promise<AiConfiguration> {
  const path = !change
    ? ""
    : change.action === "restore"
      ? "/restore"
      : "/components/" +
        change.id +
        (change.action === "restoreComponent" ? "/restore" : "");
  const response = await fetch(aiConfigurationRoute + path, {
    method: !change
      ? "GET"
      : change.action === "applyComponent"
        ? "PUT"
        : "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Day18-UI": "ai-configuration",
    },
    ...(change && {
      body: JSON.stringify({
        expectedRevision: change.expectedRevision,
        ...("assignment" in change && { assignment: change.assignment }),
      }),
    }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw new AiConfigurationRequestError(
      typeof data?.error === "string"
        ? data.error
        : "AI Configuration request failed.",
      response.status,
      typeof data?.componentId === "string" ? data.componentId : undefined,
    );
  const assignments = parseAiAssignments(data?.assignments);
  const draft =
    data?.draft === null ? null : parseAiAssignments(data?.draft?.assignments);
  if (
    !assignments ||
    draft === undefined ||
    data.schemaVersion !== aiConfigurationSchemaVersion ||
    !Number.isSafeInteger(data.revision) ||
    !Number.isSafeInteger(data.activeRevision) ||
    !Number.isSafeInteger(data.updatedAt) ||
    data.activeRevision < 1 ||
    data.revision < data.activeRevision ||
    (draft && data.draft.baseRevision !== data.activeRevision)
  )
    throw new Error("The server returned invalid AI Configuration.");
  return {
    schemaVersion: aiConfigurationSchemaVersion,
    revision: data.revision,
    activeRevision: data.activeRevision,
    updatedAt: data.updatedAt,
    assignments,
    draft: draft && { baseRevision: data.activeRevision, assignments: draft },
  };
}
