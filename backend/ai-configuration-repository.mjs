import {
  aiConfigurationSchemaVersion,
  isAiComponentId,
  parseAiAssignments,
  parseAiModelAssignment,
} from "../shared/ai-configuration-contract.ts";

export class AiConfigurationError extends Error {
  constructor(status, message, componentId) {
    super(message);
    this.status = status;
    this.componentId = componentId;
  }
}

function assignmentsOrError(value) {
  const assignments = parseAiAssignments(value);
  if (!assignments)
    throw new AiConfigurationError(400, "Invalid AI component assignments.");
  return assignments;
}

export function createAiConfigurationRepository(
  db,
  { defaults, initialAssignments = defaults, now = Date.now },
) {
  const defaultAssignments = assignmentsOrError(defaults);
  if (
    Object.values(defaultAssignments).some(
      (pair) => pair.providerId !== "openai",
    )
  )
    throw new Error("AI system defaults must use OpenAI.");
  const seed = JSON.stringify(assignmentsOrError(initialAssignments));

  db.exec("SAVEPOINT ai_configuration_init");
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS ai_configuration (
      id INTEGER PRIMARY KEY CHECK(id=1),
      schema_version INTEGER NOT NULL CHECK(schema_version>=1),
      revision INTEGER NOT NULL CHECK(revision>=1),
      active_revision INTEGER NOT NULL CHECK(active_revision BETWEEN 1 AND revision),
      updated_at INTEGER NOT NULL,
      assignments TEXT NOT NULL CHECK(json_valid(assignments)),
      draft TEXT CHECK(draft IS NULL OR json_valid(draft))
    )`);
    db.prepare(
      `INSERT INTO ai_configuration
      (id,schema_version,revision,active_revision,updated_at,assignments)
      VALUES (1,?,1,1,?,?) ON CONFLICT(id) DO NOTHING`,
    ).run(aiConfigurationSchemaVersion, now(), seed);
    db.exec("RELEASE ai_configuration_init");
  } catch (error) {
    db.exec("ROLLBACK TO ai_configuration_init; RELEASE ai_configuration_init");
    throw error;
  }

  const read = db.prepare("SELECT * FROM ai_configuration WHERE id=1");
  const saveDraft =
    db.prepare(`UPDATE ai_configuration SET draft=?,revision=revision+1
    WHERE id=1 AND schema_version=? AND revision=? RETURNING *`);
  const activate = db.prepare(`UPDATE ai_configuration
    SET assignments=?,draft=NULL,revision=revision+1,active_revision=revision+1,updated_at=?
    WHERE id=1 AND schema_version=? AND revision=? RETURNING *`);
  const activateComponent = db.prepare(`UPDATE ai_configuration
    SET assignments=json_set(assignments,:path,json(:assignment)),
        draft=CASE WHEN draft IS NULL THEN NULL ELSE json_set(draft,:path,json(:assignment)) END,
        revision=revision+1,active_revision=revision+1,updated_at=:now
    WHERE id=1 AND schema_version=:schemaVersion AND revision=:revision RETURNING *`);

  function snapshot(row) {
    if (!row)
      throw new AiConfigurationError(
        409,
        "AI Configuration changed. Reload it before saving.",
      );
    if (row.schema_version !== aiConfigurationSchemaVersion)
      throw new AiConfigurationError(
        503,
        "Unsupported AI Configuration version.",
      );
    const assignments = parseAiAssignments(JSON.parse(row.assignments));
    const draftAssignments =
      row.draft === null ? null : parseAiAssignments(JSON.parse(row.draft));
    if (!assignments || draftAssignments === undefined)
      throw new AiConfigurationError(503, "Saved AI Configuration is invalid.");
    return Object.freeze({
      schemaVersion: row.schema_version,
      revision: row.revision,
      activeRevision: row.active_revision,
      updatedAt: row.updated_at,
      assignments,
      draft:
        draftAssignments &&
        Object.freeze({
          baseRevision: row.active_revision,
          assignments: draftAssignments,
        }),
    });
  }

  function activateAssignments(assignments, revision) {
    return snapshot(
      activate.get(
        JSON.stringify(assignmentsOrError(assignments)),
        now(),
        aiConfigurationSchemaVersion,
        revision,
      ),
    );
  }

  function activateAssignment(id, value, revision) {
    if (!isAiComponentId(id))
      throw new AiConfigurationError(404, "AI component not found.");
    const assignment = parseAiModelAssignment(value);
    if (!assignment)
      throw new AiConfigurationError(400, "Invalid AI model assignment.", id);
    return snapshot(
      activateComponent.get({
        path: "$." + id,
        assignment: JSON.stringify(assignment),
        now: now(),
        schemaVersion: aiConfigurationSchemaVersion,
        revision,
      }),
    );
  }

  return {
    get: () => snapshot(read.get()),
    saveDraft: (assignments, revision) =>
      snapshot(
        saveDraft.get(
          JSON.stringify(assignmentsOrError(assignments)),
          aiConfigurationSchemaVersion,
          revision,
        ),
      ),
    apply: activateAssignments,
    restore: (revision) => activateAssignments(defaultAssignments, revision),
    applyComponent: activateAssignment,
    restoreComponent: (id, revision) =>
      activateAssignment(id, defaultAssignments[id], revision),
  };
}
