import { it, expect, vi } from "vitest";
import {
  createRetrievalStore,
  defaultRetrieval,
  effectiveRetrieval,
  retrievalStorageKey,
} from "./knowledge-retrieval-state";

it("Q&A changes have one effective contract across subscribers, navigation and reload", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  const qa = createRetrievalStore(() => storage),
    chat = vi.fn();
  const unsubscribe = qa.subscribe(chat);
  qa.update("retrievalMode", "hybrid");
  qa.update("strategy", "Fixed Size");
  qa.update("hybridVectorK", "7");
  qa.update("hybridLexicalK", "6");
  qa.update("finalK", "4");
  qa.update("threshold", 0.67);
  qa.update("thresholdEnabled", true);
  expect(chat).toHaveBeenCalledTimes(7);
  const effective = effectiveRetrieval(qa.getSnapshot());
  expect(effective).toEqual({
    retrievalMode: "hybrid",
    strategy: "Fixed Size",
    topK: 4,
    vectorTopK: 7,
    lexicalTopK: 6,
    finalTopK: 4,
    threshold: 0.67,
  });
  expect(
    effectiveRetrieval(createRetrievalStore(() => storage).getSnapshot()),
  ).toEqual(effective);
  qa.update("retrievalMode", "lexical");
  qa.update("lexicalK", "8");
  expect(effectiveRetrieval(qa.getSnapshot())).toMatchObject({
    topK: 8,
    threshold: null,
  });
  qa.update("retrievalMode", "vector");
  qa.update("k", "9");
  expect(effectiveRetrieval(qa.getSnapshot())).toMatchObject({
    topK: 9,
    threshold: 0.67,
  });
  expect(JSON.parse(values.get(retrievalStorageKey)!)).not.toHaveProperty(
    "enabled",
  );
  unsubscribe();
});
it("corrupt storage falls back safely and denied persistence retains in-memory edits", () => {
  const store = createRetrievalStore(() => ({
    getItem: () => "{",
    setItem: () => {
      throw Error("unavailable");
    },
  }));
  expect(store.getSnapshot()).toEqual(defaultRetrieval);
  store.update("k", "11");
  expect(effectiveRetrieval(store.getSnapshot()).topK).toBe(11);
});
