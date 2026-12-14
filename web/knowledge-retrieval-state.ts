import { useSyncExternalStore } from "react";
import { ragConfig, type RetrievalMode } from "../shared/knowledge-rag-config";
import type { Strategy } from "../shared/knowledge-chunk-config";

export const retrievalStorageKey = "week5-retrieval-v1";
export const defaultRetrieval = {
  retrievalMode: ragConfig.retrievalMode,
  strategy: ragConfig.strategy,
  k: String(ragConfig.topK),
  lexicalK: String(ragConfig.topK),
  hybridVectorK: String(ragConfig.vectorTopK),
  hybridLexicalK: String(ragConfig.lexicalTopK),
  finalK: String(ragConfig.finalTopK),
  threshold: 0.3,
  thresholdEnabled: false,
};
export type RetrievalState = typeof defaultRetrieval;
export function effectiveRetrieval(s: RetrievalState) {
  return {
    retrievalMode: s.retrievalMode,
    strategy: s.strategy,
    topK: Number(
      s.retrievalMode === "hybrid"
        ? s.finalK
        : s.retrievalMode === "lexical"
          ? s.lexicalK
          : s.k,
    ),
    vectorTopK: Number(s.hybridVectorK),
    lexicalTopK: Number(s.hybridLexicalK),
    finalTopK: Number(s.finalK),
    threshold:
      s.retrievalMode !== "lexical" && s.thresholdEnabled ? s.threshold : null,
  };
}
function restore(raw: string | null): RetrievalState {
  const s = { ...defaultRetrieval };
  try {
    const v = JSON.parse(raw ?? "null");
    if (!v || typeof v !== "object") return s;
    if (["vector", "lexical", "hybrid"].includes(v.retrievalMode))
      s.retrievalMode = v.retrievalMode;
    if (["Fixed Size", "Structure-based"].includes(v.strategy))
      s.strategy = v.strategy;
    for (const key of [
      "k",
      "lexicalK",
      "hybridVectorK",
      "hybridLexicalK",
      "finalK",
    ] as const)
      if (typeof v[key] === "string" && v[key].length <= 10) s[key] = v[key];
    if (
      typeof v.threshold === "number" &&
      Number.isFinite(v.threshold) &&
      v.threshold >= 0 &&
      v.threshold <= 1
    )
      s.threshold = v.threshold;
    if (typeof v.thresholdEnabled === "boolean")
      s.thresholdEnabled = v.thresholdEnabled;
  } catch {
    /* Invalid or unavailable storage uses defaults. */
  }
  return s;
}
export function createRetrievalStore(
  storage: () => Pick<Storage, "getItem" | "setItem"> | undefined,
) {
  let state: RetrievalState | undefined;
  const listeners = new Set<() => void>();
  const read = () => {
    try {
      return restore(storage()?.getItem(retrievalStorageKey) ?? null);
    } catch {
      return { ...defaultRetrieval };
    }
  };
  const getSnapshot = () => (state ??= read());
  return {
    getSnapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh() {
      state = read();
      listeners.forEach((fn) => fn());
    },
    update<K extends keyof RetrievalState>(key: K, value: RetrievalState[K]) {
      state = { ...getSnapshot(), [key]: value };
      try {
        storage()?.setItem(retrievalStorageKey, JSON.stringify(state));
      } catch {
        /* Keep the in-memory setting usable. */
      }
      listeners.forEach((fn) => fn());
    },
  };
}
export const retrievalStore = createRetrievalStore(() =>
  typeof localStorage === "undefined" ? undefined : localStorage,
);
if (typeof window !== "undefined")
  window.addEventListener("storage", (event) => {
    if (event.key === retrievalStorageKey || event.key === null)
      retrievalStore.refresh();
  });
export function useRetrievalSettings() {
  const state = useSyncExternalStore(
    retrievalStore.subscribe,
    retrievalStore.getSnapshot,
    retrievalStore.getSnapshot,
  );
  return {
    ...state,
    effective: effectiveRetrieval(state),
    setRetrievalMode: (v: RetrievalMode) =>
      retrievalStore.update("retrievalMode", v),
    setStrategy: (v: Strategy) => retrievalStore.update("strategy", v),
    setK: (v: string) => retrievalStore.update("k", v),
    setLexicalK: (v: string) => retrievalStore.update("lexicalK", v),
    setHybridVectorK: (v: string) => retrievalStore.update("hybridVectorK", v),
    setHybridLexicalK: (v: string) =>
      retrievalStore.update("hybridLexicalK", v),
    setFinalK: (v: string) => retrievalStore.update("finalK", v),
    setThreshold: (v: number) => retrievalStore.update("threshold", v),
    setThresholdEnabled: (v: boolean) =>
      retrievalStore.update("thresholdEnabled", v),
  };
}
