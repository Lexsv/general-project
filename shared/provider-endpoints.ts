import { activeProviderEndpoints } from "./active-providers.ts";
export type BuiltinEndpointId = "openai" | "opencode-console" | "ollama" | "gemini";
export const DEFAULT_ENDPOINTS: Record<BuiltinEndpointId, string> = {
  ...activeProviderEndpoints,
  gemini: "https://generativelanguage.googleapis.com/v1beta/models",
};

export function validateEndpoint(id: BuiltinEndpointId, endpoint: string): string | undefined {
  if (id === "ollama") return endpoint === DEFAULT_ENDPOINTS.ollama ? undefined : "Configure OLLAMA_BASE_URL on the backend.";
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || /[?#]/.test(endpoint) || endpoint.trim() !== endpoint)
      return "Use an HTTPS URL without credentials, query, or fragment.";
    if (url.pathname !== new URL(DEFAULT_ENDPOINTS[id]).pathname)
      return `Keep the required path ${new URL(DEFAULT_ENDPOINTS[id]).pathname}.`;
    return undefined;
  } catch { return "Enter a valid HTTPS endpoint URL."; }
}

export function discoveryEndpoint(id: "opencode-console", endpoint: string): string {
  const problem = validateEndpoint(id, endpoint);
  if (problem) throw new Error(problem);
  return new URL("/inference/v1/models", endpoint).href;
}

// Console settings expose the provider base; legacy snapshots retain the chat URL.
export function consoleBaseEndpoint(endpoint: string): string {
  const url = new URL(endpoint);
  url.pathname = "/inference";
  return url.href.replace(/\/$/, "");
}

export function consoleConfiguredEndpoint(base: string): string {
  const url = new URL(base);
  if (url.pathname !== "/inference" && url.pathname !== "/inference/") throw new Error("Keep the required path /inference.");
  url.pathname = "/inference/openai/v1/chat/completions";
  return url.href;
}
