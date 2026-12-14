import { DocumentProblem } from "./knowledge-extraction.mjs";

// Only external retrieval boundaries may produce this marker. Shared SQLite,
// input and context errors deliberately cannot trigger hybrid fallback.
export class RetrievalUnavailable extends DocumentProblem {
  constructor(mechanism) {
    super(
      `${mechanism === "vector" ? "Vector" : "Lexical"} Search is unavailable.`,
      503,
    );
    this.mechanism = mechanism;
  }
}

// Created only where a known remote/configuration failure is identified. A
// DocumentProblem status alone does not distinguish it from a shared invariant.
export class IndependentRetrievalFailure extends DocumentProblem {}

const networkCodes = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_ABORTED",
]);
export function recognizedNetworkFailure(error) {
  // Native fetch commonly wraps the socket error in TypeError.cause. Do not
  // recognize arbitrary TypeErrors, exception names or message substrings.
  for (let depth = 0, e = error; e && depth < 4; depth++, e = e.cause) {
    if (
      networkCodes.has(e.code) ||
      (e instanceof DOMException &&
        ["AbortError", "TimeoutError"].includes(e.name))
    )
      return true;
  }
  return false;
}
export async function independentRequest(mechanism, invoke) {
  try {
    return await invoke();
  } catch (error) {
    if (
      error instanceof IndependentRetrievalFailure ||
      recognizedNetworkFailure(error)
    )
      throw new RetrievalUnavailable(mechanism);
    throw error;
  }
}
