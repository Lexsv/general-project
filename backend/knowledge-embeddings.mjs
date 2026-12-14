import { getEncoding } from "js-tiktoken";
import { createHash } from "node:crypto";
import {
  collections,
  embeddingProfile,
  ollamaEmbeddingKey,
  isEmbeddingModel,
  estimatedEmbeddingCost,
} from "../shared/embedding-config.ts";
import { DocumentProblem } from "./knowledge-extraction.mjs";
import { IndependentRetrievalFailure, recognizedNetworkFailure } from "./knowledge-retrieval-failure.mjs";
import { OllamaValidationError, ollamaEmbeddingDimensions, ollamaUsage } from "../shared/ollama-protocol.ts";
import { embeddingVerificationText, vectorValid } from "./knowledge-vector-contracts.ts";
export { vectorValid };
let encoder;
export function inputTokens(text) {
  encoder ??= getEncoding("cl100k_base");
  return encoder.encode(text, [], []).length;
}
export function selectModel(model) {
  const profile = embeddingProfile(model);
  if (!profile)
    throw new DocumentProblem("Unsupported embedding model.", 400);
  return { provider: profile.provider, model, dimensions: profile.dimensions };
}
export function collectionForEmbedding(strategy, profile) {
  const name = collections[strategy];
  return profile.provider === "ollama"
    ? `${name}_ollama_${createHash("sha256").update(profile.model).digest("hex").slice(0, 32)}`
    : name;
}
export async function configuredEmbedding(assignment, ollama) {
  if (assignment?.providerId === "openai" && isEmbeddingModel(assignment.modelId))
    return selectModel(assignment.modelId);
  if (assignment?.providerId === "ollama" && ollama) {
    const metadata = await ollamaEmbeddingRequest(() => ollama.describeEmbedding(assignment.modelId));
    const dimensions = ollamaEmbeddingDimensions(metadata);
    if (metadata.id === assignment.modelId && dimensions)
      return selectModel(ollamaEmbeddingKey(metadata.id, dimensions));
  }
  throw new DocumentProblem("The assigned embedding model is unavailable. Update AI Configuration.", 409);
}
async function ollamaEmbeddingRequest(invoke) {
  try { return await invoke(); }
  catch (error) {
    if (error instanceof OllamaValidationError)
      throw new DocumentProblem(error.message, error.status ?? 409);
    if (recognizedNetworkFailure(error))
      throw new IndependentRetrievalFailure("The local Ollama embedding service is unavailable.", 503);
    throw error;
  }
}

export function createEmbeddingProvider(transport, ollama) {
  const openai = new OpenAIEmbeddingProvider(transport);
  const local = new OllamaEmbeddingProvider(ollama);
  const adapter = id => {
    if (id === "ollama") return local;
    if (id === "openai") return openai;
    throw new DocumentProblem("Unsupported embedding provider.", 400);
  };
  return {
    get revision() { return openai.revision; },
    revisionFor: id => adapter(id).revision,
    discover: (refresh, providerId = "openai") => adapter(providerId).discover(refresh),
    verify: profile => adapter(profile.provider).verify(profile),
    embedBatch: (profile, inputs) => adapter(profile.provider).embedBatch(profile, inputs),
    embedOne: (profile, text) => adapter(profile.provider).embedOne(profile, text),
  };
}

/** @implements {import("./knowledge-vector-contracts.ts").EmbeddingProvider} */
class OllamaEmbeddingProvider {
  id = "ollama";
  revision = 0;
  constructor(ollama) { this.ollama = ollama; }
  async discover() {
    const catalog = await ollamaEmbeddingRequest(() => this.ollama.discover());
    return catalog.filter(ollamaEmbeddingDimensions).map(model => ollamaEmbeddingKey(model.id, model.embeddingDimensions));
  }
  async embedBatch(profile, inputs) {
    validateInputs(inputs);
    const selected = embeddingProfile(profile.model);
    if (selected?.provider !== "ollama" || selected.dimensions !== profile.dimensions)
      throw new DocumentProblem("Invalid Ollama embedding profile.", 409);
    const started = performance.now();
    const response = await ollamaEmbeddingRequest(() => this.ollama.embed(selected.modelId, selected.dimensions, inputs));
    if (response?.model !== selected.modelId || !Array.isArray(response.embeddings) ||
        response.embeddings.length !== inputs.length || !response.embeddings.every(vector => vectorValid(vector, selected.dimensions)))
      throw new DocumentProblem("Ollama returned a mismatched embedding model, response count, or vector dimensions.", 502);
    return {
      model: profile.model,
      vectors: response.embeddings,
      tokens: ollamaUsage(response).input ?? null,
      durationMs: Math.round(performance.now() - started),
    };
  }
  embedOne(profile, text) { return this.embedBatch(profile, [text]); }
  async verify(profile) {
    const result = await this.embedOne(profile, embeddingVerificationText);
    return { ...profile, actualTokens: result.tokens, cost: 0, durationMs: result.durationMs, verifiedAt: new Date().toISOString() };
  }
}

function validateInputs(inputs) {
  if (!inputs.length || inputs.length > 64 || inputs.some(text => typeof text !== "string" || !text.trim()))
    throw new DocumentProblem("Invalid embedding inputs.");
}
/** EmbeddingProvider boundary. Only credential transport knows the saved-key implementation. */
/** @implements {import("./knowledge-vector-contracts.ts").EmbeddingProvider} */
export class OpenAIEmbeddingProvider {
  id = "openai";
  get revision() {
    return this.transport.openAIRevision?.() ?? 0;
  }
  constructor(transport) {
    this.transport = transport;
  }
  async discover(refresh = false) {
    const r = await this.transport.discoverOpenAI(refresh);
    if (r.status !== 200)
      throw new DocumentProblem(
        "Model discovery failed (HTTP " +
          r.status +
          "). Verify the saved OpenAI connection.",
        r.status,
      );
    return r.body.ids.filter(isEmbeddingModel);
  }
  async embedBatch(profile, inputs) {
    validateInputs(inputs);
    const start = performance.now();
    let result;
    try {
      result = await this.transport.embedOpenAI({
        model: profile.model,
        input: inputs,
        encoding_format: "float",
      });
    } catch (error) {
      // A decoder can identify an external protocol failure at its exact
      // boundary. Arbitrary SyntaxErrors/TypeErrors remain internal failures.
      if (error instanceof IndependentRetrievalFailure) throw error;
      if (!recognizedNetworkFailure(error)) throw new DocumentProblem("Embedding transport failed unexpectedly.",502);
      throw new IndependentRetrievalFailure(
        "OpenAI request interrupted. Usage may have been billed; retry explicitly.",
        502,
      );
    }
    if (!result || !Number.isInteger(result.status) || result.status < 100 || result.status > 599)
      throw new TypeError("Invalid embedding transport contract.");
    if (result.status !== 200)
      throw new IndependentRetrievalFailure(
        "OpenAI embeddings returned HTTP " +
          result.status +
          ". Verify access or retry.",
        result.status,
      );
    const body = result.body;
    if (
      !body || typeof body !== "object" || Array.isArray(body) ||
      body?.model !== profile.model ||
      !Array.isArray(body.data) ||
      body.data.length !== inputs.length
    )
      throw new IndependentRetrievalFailure(
        "OpenAI returned a mismatched model or response count.",
      );
    const vectors = new Array(inputs.length);
    for (const item of body.data) {
      if (
        !item || typeof item !== "object" || Array.isArray(item) ||
        !Number.isInteger(item.index) ||
        item.index < 0 ||
        item.index >= inputs.length ||
        vectors[item.index] ||
        !vectorValid(item.embedding, profile.dimensions)
      )
        throw new IndependentRetrievalFailure(
          "Invalid vector, dimensions or input index in provider response.",
        );
      vectors[item.index] = item.embedding;
    }
    const n = body.usage?.prompt_tokens;
    return {
      vectors,
      model: body.model,
      tokens: Number.isSafeInteger(n) && n >= 0 ? n : null,
      durationMs: Math.round(performance.now() - start),
    };
  }
  async embedOne(profile, text) {
    return this.embedBatch(profile, [text]);
  }
  async verify(profile) {
    if (!(await this.discover()).includes(profile.model))
      throw new DocumentProblem(
        "Model was not discovered for this account.",
        409,
      );
    const r = await this.embedOne(
      profile,
      embeddingVerificationText,
    );
    return {
      ...profile,
      actualTokens: r.tokens,
      cost: estimatedEmbeddingCost(r.tokens, profile.model),
      durationMs: r.durationMs,
      verifiedAt: new Date().toISOString(),
    };
  }
}
export function embeddingGroups(items) {
  const groups = [];
  let group = [],
    tokens = 0;
  for (const item of items) {
    if (item.tokens > 8191 || !item.tokens)
      throw new DocumentProblem(
        "A chunk exceeds the provider input limit or is empty. Regenerate smaller chunks.",
      );
    if (group.length === 64 || tokens + item.tokens > 65536) {
      groups.push(group);
      group = [];
      tokens = 0;
    }
    group.push(item);
    tokens += item.tokens;
  }
  if (group.length) groups.push(group);
  return groups;
}
