import type { SavedCredentialStatus } from "./saved-credentials";

export type EmbeddingProviderConfiguration = {
  provider: string;
  endpoint: string;
};
export type EmbeddingConnection = {
  scope: string;
  credential: SavedCredentialStatus | undefined;
  models: string[] | null;
  error: string | null;
  pending: Promise<string[]> | null;
  generation: number;
};
// Session-only, nonsecret state. No chunk/document settings or persisted credentials.
const connections = new Map<string, EmbeddingConnection>();
export function embeddingConnection(
  configuration: EmbeddingProviderConfiguration,
  credential: SavedCredentialStatus | undefined,
): EmbeddingConnection {
  const scope = configuration.provider + "/" + configuration.endpoint;
  let entry = connections.get(scope);
  if (!entry || entry.credential !== credential) {
    entry = {
      scope,
      credential,
      models: null,
      error: null,
      pending: null,
      generation: 0,
    };
    connections.set(scope, entry);
  }
  return entry;
}
export function verifyEmbeddingConnection(
  entry: EmbeddingConnection,
  discover: () => Promise<string[]>,
  force = false,
): Promise<string[]> {
  if (entry.pending) return entry.pending;
  if (entry.models && !entry.error && !force)
    return Promise.resolve(entry.models);
  const generation = ++entry.generation;
  entry.error = null;
  const current = () =>
    connections.get(entry.scope) === entry && entry.generation === generation;
  const pending = Promise.resolve()
    .then(discover)
    .then((models) => {
      if (
        !Array.isArray(models) ||
        models.some((model) => typeof model !== "string" || !model)
      )
        throw Error(
          "Embedding model discovery returned an invalid response. Retry verification.",
        );
      if (!current())
        throw Error(
          entry.error ??
            "Embedding provider configuration changed. Verify again.",
        );
      entry.models = models;
      entry.error = null;
      return models;
    })
    .catch((error) => {
      if (current()) {
        entry.models = null;
        entry.error =
          error instanceof Error
            ? error.message
            : "Embedding connection verification failed.";
      }
      throw error;
    })
    .finally(() => {
      if (entry.pending === pending) entry.pending = null;
    });
  entry.pending = pending;
  return pending;
}
export function failEmbeddingConnection(
  entry: EmbeddingConnection,
  reason: string,
) {
  entry.generation++;
  entry.models = null;
  entry.error = reason;
}
export const embeddingConnectionFailure = (reason: string) =>
  !/Qdrant/i.test(reason) &&
  /OpenAI (?:embeddings returned HTTP (?:401|403|408|429|5\d\d)|request interrupted|connection)|Model discovery failed|saved (?:OpenAI key|credential)|authentication|not authorized|unauthorized/i.test(
    reason,
  );
