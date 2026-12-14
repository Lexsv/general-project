import { normalizedMcpEndpoint } from "./mcp-endpoint.ts";

// Accept only explicit public website fields, never service identifiers or templates.
export function serviceWebsite(value: unknown, endpoint: string) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value) ||
      /[{}\x00-\x20\x7f]/.test(value)) return;
  const url = normalizedMcpEndpoint(value);
  if (url && url !== normalizedMcpEndpoint(endpoint)) return url;
}

// Used only for display. Keep inferred origins out of saved website metadata.
export function endpointWebsiteOrigin(endpoint: string) {
  if (typeof endpoint !== "string" || !/^https?:\/\/[^/?#]/i.test(endpoint) ||
      /[\\\s\x00-\x1f\x7f{}]/.test(endpoint)) return;
  try {
    const url = new URL(endpoint);
    const hostname = url.hostname.replace(/^mcp\./, "");
    if (!hostname || hostname.startsWith(".") || hostname.includes("..") || /[{}]/.test(hostname)) return;
    url.hostname = hostname;
    // URL setters can silently ignore or reinterpret an invalid hostname.
    if (url.hostname === hostname) return url.origin;
  } catch {
    return;
  }
}

export function serviceVersion(value: unknown) {
  if (typeof value === "string" && value.length <= 128 && value.trim() &&
      !/[\x00-\x1f\x7f]/.test(value)) return value.trim();
}
