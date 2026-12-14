export const embeddingVerificationText = "Knowledge Base embedding connectivity test.";

export function vectorValid(vector: unknown, dimensions: number): vector is number[] {
  if (!Array.isArray(vector) || vector.length !== dimensions) return false;
  let nonzero = false;
  for (let i = 0; i < dimensions; i++) {
    if (!Object.hasOwn(vector, i) || !Number.isFinite(vector[i])) return false;
    if (vector[i] !== 0) nonzero = true;
  }
  return nonzero;
}

export interface EmbeddingProfile {
  provider: string;
  model: string;
  dimensions: number;
}
export interface EmbeddingResponse {
  vectors: number[][];
  model: string;
  tokens: number | null;
  durationMs: number;
}
export interface EmbeddingProvider {
  readonly id: string;
  discover(refresh?: boolean): Promise<string[]>;
  verify(profile: EmbeddingProfile): Promise<{
    dimensions: number;
    actualTokens: number | null;
    durationMs: number;
    cost: number | null;
  }>;
  embedOne(profile: EmbeddingProfile, text: string): Promise<EmbeddingResponse>;
  embedBatch(
    profile: EmbeddingProfile,
    texts: string[],
  ): Promise<EmbeddingResponse>;
}
export interface VectorPoint {
  id: string;
  payload: Record<string, unknown>;
  vector?: number[];
}
export interface VectorStore {
  collection(
    name: string,
    profile: EmbeddingProfile,
    create?: boolean,
    allowMissing?: boolean,
  ): Promise<{
    name: string;
    points: number;
    model: string;
    dimensions: number;
    distance: string;
  } | null>;
  search(name: string, vector: number[], batches: string[], limit: number, threshold: number | null, documentIds: string[]): Promise<{id: string | number; score: number}[]>;
  get(name: string, ids: string[], vectors?: boolean): Promise<VectorPoint[]>;
  put(name: string, points: VectorPoint[]): Promise<unknown>;
  countBatch(name: string, batch: string): Promise<number>;
  verify(
    name: string,
    points: VectorPoint[],
    profile: EmbeddingProfile,
    batch: string,
  ): Promise<void>;
  removeOwned(
    name: string,
    ids: string[],
    ownership: Record<string, string>,
  ): Promise<void>;
}
