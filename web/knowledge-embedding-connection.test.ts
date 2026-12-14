import { expect, it, vi } from "vitest";
import {
  embeddingConnection,
  verifyEmbeddingConnection,
  failEmbeddingConnection,
  embeddingConnectionFailure,
} from "./knowledge-embedding-connection";
const credential = () => ({ saved: true, verification: "verified" as const });
const config = (provider: string, endpoint = "https://example.invalid/v1") => ({
  provider,
  endpoint,
});
it("caches successful discovery and coalesces concurrent and explicit checks", async () => {
  const entry = embeddingConnection(config("cache"), credential()),
    discover = vi.fn(async () => ["small", "large"]);
  const first = verifyEmbeddingConnection(entry, discover);
  expect(verifyEmbeddingConnection(entry, discover, true)).toBe(first);
  await first;
  expect(await verifyEmbeddingConnection(entry, discover)).toEqual([
    "small",
    "large",
  ]);
  expect(discover).toHaveBeenCalledTimes(1);
  await verifyEmbeddingConnection(entry, discover, true);
  expect(discover).toHaveBeenCalledTimes(2);
});
it("isolates providers, endpoints and credential configurations", async () => {
  const status = credential(),
    discover = vi.fn(async () => ["small"]),
    a = embeddingConnection(config("provider-a"), status);
  await verifyEmbeddingConnection(a, discover);
  expect(embeddingConnection(config("provider-a"), status)).toBe(a);
  const b = embeddingConnection(config("provider-b"), status),
    c = embeddingConnection(
      config("provider-a", "https://other.invalid/v1"),
      status,
    ),
    d = embeddingConnection(config("provider-a"), credential());
  for (const entry of [b, c, d]) {
    expect(entry.models).toBeNull();
    await verifyEmbeddingConnection(entry, discover);
  }
  expect(discover).toHaveBeenCalledTimes(4);
});
it("retries a failed check only when requested again", async () => {
  const entry = embeddingConnection(config("retry"), credential()),
    discover = vi
      .fn()
      .mockRejectedValueOnce(Error("OpenAI connection unavailable."))
      .mockResolvedValue(["small"]);
  await expect(verifyEmbeddingConnection(entry, discover)).rejects.toThrow(
    "OpenAI connection unavailable",
  );
  expect(discover).toHaveBeenCalledOnce();
  expect(entry.error).toContain("unavailable");
  await verifyEmbeddingConnection(entry, discover);
  expect(entry.error).toBeNull();
  expect(discover).toHaveBeenCalledTimes(2);
});
it("rejects stale responses after credential changes", async () => {
  const profile = config("stale"),
    old = embeddingConnection(profile, credential());
  let release!: (models: string[]) => void;
  const pending = verifyEmbeddingConnection(
    old,
    () => new Promise((resolve) => (release = resolve)),
  );
  const rejected = expect(pending).rejects.toThrow("configuration changed");
  await Promise.resolve();
  const current = embeddingConnection(profile, credential());
  await verifyEmbeddingConnection(current, async () => ["current"]);
  release(["stale"]);
  await rejected;
  expect(current.models).toEqual(["current"]);
});
it("an actual operation failure invalidates pending and cached verification", async () => {
  const entry = embeddingConnection(config("operation"), credential());
  let release!: (models: string[]) => void;
  const pending = verifyEmbeddingConnection(
    entry,
    () => new Promise((resolve) => (release = resolve)),
  );
  const rejected = expect(pending).rejects.toThrow("HTTP 401");
  await Promise.resolve();
  failEmbeddingConnection(entry, "OpenAI embeddings returned HTTP 401.");
  release(["stale"]);
  await rejected;
  expect(entry.models).toBeNull();
  await verifyEmbeddingConnection(entry, async () => ["recovered"], true);
  expect(entry.models).toEqual(["recovered"]);
});
it("rejects malformed catalogs without caching success", async () => {
  const entry = embeddingConnection(config("malformed"), credential());
  await expect(
    verifyEmbeddingConnection(entry, async () => ({}) as any),
  ).rejects.toThrow("invalid response");
  expect(entry.models).toBeNull();
});
it("separates embedding connectivity/authentication failures from Qdrant and internal errors", () => {
  for (const reason of [
    "OpenAI embeddings returned HTTP 401.",
    "OpenAI request interrupted.",
    "OpenAI connection unavailable.",
    "Model discovery failed (HTTP 503).",
    "Saved credential operation unavailable.",
  ])
    expect(embeddingConnectionFailure(reason)).toBe(true);
  for (const reason of [
    "Qdrant request failed (HTTP 401). Check authentication.",
    "Embedding transport failed unexpectedly.",
    "Invalid internal embedding adapter.",
    "Chunk approval changed.",
    "OpenAI embeddings returned HTTP 400.",
  ])
    expect(embeddingConnectionFailure(reason)).toBe(false);
});
