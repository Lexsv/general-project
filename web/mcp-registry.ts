import { serviceVersion, serviceWebsite } from "../shared/mcp-service-info";
import { registryIcon, type RegistryIcon } from "./mcp-registry-icon";
import type { McpConfig } from "./mcp-connections";
import { normalizedMcpEndpoint } from "../shared/mcp-endpoint";

export type RegistryDraft = Pick<McpConfig, "name" | "description" | "endpoint" | "transport"> & {
  websiteUrl?: string;
  registryVersion?: string;
  authMethods?: ("bearer" | "headers")[];
};

export type RegistryEntry = {
  id: string;
  name: string;
  description: string;
  icon?: RegistryIcon;
  draft: RegistryDraft;
};

export type RegistryPage = { entries: RegistryEntry[]; nextCursor?: string };

const pageSize = 16;

export class RegistryError extends Error {}

function publicRemote(value: unknown): Pick<RegistryDraft, "endpoint" | "transport" | "authMethods"> | undefined {
  if (!value || typeof value !== "object" || !("type" in value) || !("url" in value)) return;
  if (value.type !== "streamable-http" && value.type !== "sse") return;
  if (typeof value.url !== "string" || /[{}]|%7[bd]/i.test(value.url) || !/^https:\/\//i.test(value.url))
    return;
  const endpoint = normalizedMcpEndpoint(value.url);
  if (!endpoint) return;
  const remote: Pick<RegistryDraft, "endpoint" | "transport" | "authMethods"> = {endpoint, transport:value.type};
  // Only structured, required header declarations on this remote are evidence.
  const headers = "headers" in value && Array.isArray(value.headers) ? value.headers.filter(h => h?.isRequired === true) : [];
  if (headers.length === 1 && /^authorization$/i.test(headers[0].name) && /^Bearer \{[\w.-]+\}$/i.test(headers[0].value))
    remote.authMethods = ["bearer"];
  else if (headers.length && headers.every(h => h.isSecret === true && typeof h.name === "string" &&
    /^[A-Za-z][A-Za-z0-9-]{0,99}$/.test(h.name) && !/^authorization$/i.test(h.name)))
    remote.authMethods = ["headers"];
  return remote;
}

export async function fetchRegistryPage(
  search: string,
  cursor: string,
  signal: AbortSignal,
): Promise<RegistryPage> {
  const url = new URL("https://registry.modelcontextprotocol.io/v0.1/servers");
  url.searchParams.set("limit", String(pageSize));
  url.searchParams.set("version", "latest");
  if (search) url.searchParams.set("search", search);
  if (cursor) url.searchParams.set("cursor", cursor);
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
  });
  if (!response.ok)
    throw new RegistryError(
      response.status === 429
        ? "The registry is receiving too many requests. Try again shortly."
        : "The public registry is unavailable.",
    );
  const data = await response.json();
  if (!Array.isArray(data?.servers) || !data.metadata || typeof data.metadata !== "object")
    throw new RegistryError("The registry returned an unreadable page.");
  const entries: RegistryEntry[] = data.servers.slice(0, pageSize).flatMap(
    (record: {
      server?: {
        name?: string;
        title?: string;
        description?: string;
        icons?: unknown[];
        remotes?: unknown[];
        websiteUrl?: unknown;
        version?: unknown;
      };
      _meta?: Record<string, { status?: string }>;
    }): RegistryEntry[] => {
      if (record?._meta?.["io.modelcontextprotocol.registry/official"]?.status !== "active")
        return [];
      const server = record?.server;
      if (typeof server?.name !== "string" || !server.name.trim()) return [];
      const name = (typeof server.title === "string" && server.title.trim()) || server.name;
      const description = typeof server.description === "string" ? server.description : "";
      const remotes = Array.isArray(server.remotes) ? server.remotes : [];
      const options = remotes.map(publicRemote);
      const remote =
        options.find((item) => item?.transport === "streamable-http") ??
        options.find((item) => item !== undefined);
      if (!remote) return [];
      const methods = new Set(options.filter(other => other?.endpoint === remote.endpoint && other.transport === remote.transport)
        .flatMap(other => other?.authMethods ?? []));
      if (methods.size) remote.authMethods = [...methods];
      const websiteUrl = serviceWebsite(server.websiteUrl, remote.endpoint);
      const registryVersion = serviceVersion(server.version);
      return [{ id: server.name, name, description, icon: registryIcon(server.icons, remotes),
        draft: { name, description, ...remote, ...(websiteUrl && {websiteUrl}), ...(registryVersion && {registryVersion}) } }];
    },
  );
  const next = data.metadata.nextCursor;
  if (next != null && typeof next !== "string")
    throw new RegistryError("The registry returned an unreadable cursor.");
  return { entries, nextCursor: next || undefined };
}

export type RegistryResults = {
  entries: RegistryEntry[];
  loading: boolean;
  error?: string;
  hasMore: boolean;
};

// One feed per open search. Only rendered entries and consumed cursor identities live in memory.
export function createRegistryFeed(
  search: string,
  signal: AbortSignal,
  publish: (state: RegistryResults) => void,
) {
  const seenCursors = new Set<string>();
  const byId = new Map<string, RegistryEntry>();
  let cursor: string | undefined = "";
  let loading = false;
  let error: string | undefined;
  function notify() {
    publish({ entries: Array.from(byId.values()), loading, error, hasMore: cursor !== undefined });
  }
  return async function load(retry = false) {
    if (loading || signal.aborted || cursor === undefined || (error && !retry)) return;
    loading = true;
    error = undefined;
    notify();
    try {
      const page = await fetchRegistryPage(search, cursor, signal);
      if (signal.aborted) return;
      for (const entry of page.entries) {
        if (!byId.has(entry.id)) byId.set(entry.id, entry);
      }
      seenCursors.add(cursor);
      cursor = page.nextCursor && !seenCursors.has(page.nextCursor) ? page.nextCursor : undefined;
    } catch (cause) {
      error = cause instanceof RegistryError ? cause.message : "Could not load the public registry.";
    } finally {
      loading = false;
      if (!signal.aborted) notify();
    }
  };
}
