import { randomUUID } from "node:crypto";
import { createOllamaProvider } from "./ollama-provider.mjs";
import { localUiRequest, readConfig } from "./mcp-routes.mjs";
import { defaultProviderRequestTimeoutMs } from "../shared/provider-contract.ts";
import {
  ollamaRoute,
  ollamaOrigin,
  OllamaValidationError,
  validOllamaModel,
} from "../shared/ollama-protocol.ts";

// The provider identity and native API paths stay fixed. Only an operator can
// expand the set of permitted origins. Never store credentials in SQLite.
export function createOllamaConnection(
  db,
  {
    baseUrl = process.env.OLLAMA_BASE_URL,
    allowedOrigins = process.env.OLLAMA_ALLOWED_ORIGINS ?? "",
    store,
    admission,
    fetcher = fetch,
    changed,
    authorized,
  },
) {
  const initial = ollamaOrigin(baseUrl) ?? "";
  const allowed = new Set(
    [initial, ...allowedOrigins.split(",").map(ollamaOrigin)].filter(
      Boolean,
    ),
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS ollama_connection (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, settings TEXT NOT NULL)",
  );
  const row = db
    .prepare("SELECT revision,settings FROM ollama_connection WHERE id=1")
    .get();
  const defaults = {
    type: "ollama",
    name: "Ollama",
    baseUrl: initial,
    model: "",
    timeoutMs: defaultProviderRequestTimeoutMs,
    enabled: true,
    authentication: "network",
  };
  let revision = row?.revision ?? 0;
  let settings = defaults;
  if (row) {
    try {
      settings = JSON.parse(row.settings);
    } catch {
      settings = null;
    }
  }
  const valid = (s) =>
    s?.type === "ollama" &&
    typeof s.name === "string" &&
    /^[^\p{Cc}]{1,64}$/u.test(s.name) &&
    s.name.trim() &&
    allowed.has(s.baseUrl) &&
    (s.model === "" || validOllamaModel(s.model)) &&
    Number.isInteger(s.timeoutMs) &&
    s.timeoutMs >= 1000 &&
    s.timeoutMs <= 300000 &&
    typeof s.enabled === "boolean" &&
    (s.authentication === "network" ||
      (s.authentication === "bearer" && s.baseUrl.startsWith("https://")));
  const boundCredential =
    settings?.authentication === "bearer"
      ? typeof settings.credentialId === "string" &&
        /^ollama-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(
          settings.credentialId,
        )
      : settings?.credentialId === undefined;
  if (row && (
    !valid(settings) ||
    !boundCredential ||
    Object.keys(settings).some(
      (k) => !Object.hasOwn(defaults, k) && k !== "credentialId",
    )
  ))
    settings = { ...defaults, baseUrl: "", enabled: false };
  const view = () => {
    const { credentialId, ...config } = settings;
    return { ...config, revision, hasCredential: !!credentialId };
  };
  function connect(config, lifetime, draftKey) {
    return createOllamaProvider({
      admission,
      baseUrl: config.baseUrl,
      timeoutMs: config.timeoutMs,
      fetcher: async (url, init) => {
        if (!config.enabled || !allowed.has(config.baseUrl))
          throw new OllamaValidationError("Ollama is disabled.");
        const signal = AbortSignal.any([lifetime, init.signal]);
        if (config.authentication === "bearer") {
          const key = draftKey || (await store.read(config.credentialId));
          if (!key)
            throw new OllamaValidationError(
              "Ollama authentication is unavailable.",
            );
          init.headers.Authorization = "Bearer " + key;
        }
        signal.throwIfAborted();
        return fetcher(url, { ...init, signal });
      },
    });
  }
  let controller = new AbortController();
  let provider = connect(settings, controller.signal);
  let saving = false;
  async function configure(req, reply, save, signal) {
    const input = await readConfig(req);
    if (!authorized(req)) return reply(403, { error: "Access denied." });
    if (
      !input ||
      Object.keys(input).some(
        (k) => !Object.hasOwn(defaults, k) && !["revision", "key"].includes(k),
      )
    )
      return reply(400, { error: "Invalid Ollama settings." });
    const { revision: expected, key, ...config } = input;
    if (expected !== revision)
      return reply(409, { error: "Settings changed. Reopen the connection." });
    if (
      typeof config.baseUrl !== "string" ||
      !(config.baseUrl = ollamaOrigin(config.baseUrl)) ||
      !allowed.has(config.baseUrl)
    )
      return reply(400, {
        error:
          "Use an origin approved in OLLAMA_BASE_URL or OLLAMA_ALLOWED_ORIGINS, without credentials, path, query or fragment.",
      });
    if (
      !valid(config) ||
      (key !== undefined &&
        (config.authentication !== "bearer" ||
          typeof key !== "string" ||
          !/^[!-~]{1,4096}$/.test(key)))
    )
      return reply(400, {
        error:
          "Check the name, model, timeout and authentication. Bearer authentication requires HTTPS.",
      });
    if (config.authentication === "bearer") {
      if (
        !key &&
        (!settings.credentialId || config.baseUrl !== settings.baseUrl)
      )
        return reply(400, {
          error: "Enter a credential for this HTTPS origin.",
        });
      config.credentialId = key
        ? "ollama-" + randomUUID()
        : settings.credentialId;
    }
    if (saving) return reply(409, { error: "Another save is pending." });
    if (save) saving = true;
    let stored = false;
    try {
      if (config.enabled || !save || key) {
        const deadline = AbortSignal.any([
          signal,
          AbortSignal.timeout(Math.min(config.timeoutMs, 30000)),
        ]);
        const probe = connect({ ...config, enabled: true }, deadline, key);
        const models = await probe.discover(false);
        const available = models
          .filter((m) => m.local && m.completion && m.maxOutputTokens > 0)
          .map((m) => ({ id: m.id, tools: m.tools }));
        if (!authorized(req) || signal.aborted)
          return reply(403, { error: "Access denied." });
        if (!save) return reply(200, { models: available });
        if (config.enabled && config.model && !available.some((m) => m.id === config.model))
          return reply(422, {
            error:
              "Select an installed local chat model. No alternative was selected.",
          });
      }
      if (key) {
        await store.save(config.credentialId, key);
        stored = true;
      }
      if (!authorized(req) || signal.aborted)
        return reply(403, { error: "Access denied." });
      const result = db
        .prepare(
          "INSERT INTO ollama_connection VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,settings=excluded.settings WHERE revision=?",
        )
        .run(revision + 1, JSON.stringify(config), revision);
      if (!result.changes)
        return reply(409, {
          error: "Settings changed. Reopen the connection.",
        });
      stored = false;
      const previous = settings.credentialId;
      controller.abort();
      controller = new AbortController();
      settings = config;
      revision++;
      provider = connect(settings, controller.signal);
      changed();
      if (previous && previous !== settings.credentialId) {
        try {
          await store.forget(previous);
        } catch {
          return reply(200, {
            ...view(),
            warning:
              "Saved. Previous credential cleanup failed. Contact the operator.",
          });
        }
      }
      return reply(200, view());
    } catch (error) {
      const status = error?.upstreamStatus;
      const message =
        status === 401 || status === 403
          ? "Ollama rejected authentication (HTTP " + status + ")."
          : error?.name === "TimeoutError"
            ? "Ollama connection timed out."
            : "Ollama connection or storage unavailable. Check the approved origin, network and server.";
      return reply(503, { error: message });
    } finally {
      if (stored) await store.forget(config.credentialId).catch(() => {});
      if (save) saving = false;
    }
  }
  return {
    get revision() {
      return revision;
    },
    discover: () => provider.discover(),
    describeEmbedding: (...args) => provider.describeEmbedding(...args),
    embed: (...args) => provider.embed(...args),
    request: (...args) => provider.request(...args),
    async route(req, path, reply, interactiveSignal, openStream) {
      if (!path.startsWith(ollamaRoute + "/")) return false;
      if (!localUiRequest(req, "ollama") || !authorized(req)) {
        reply(403, { error: "Administrator access required." });
        return true;
      }
      const config = path === ollamaRoute + "/config";
      if (config && req.method === "GET") {
        reply(200, view());
        return true;
      }
      if (
        (config && req.method === "PUT") ||
        (path === ollamaRoute + "/test" && req.method === "POST")
      ) {
        if (!req.headers.origin || req.headers["x-day18-ui"] !== "ollama") {
          reply(403, { error: "Same-origin administrator UI required." });
          return true;
        }
        try {
          await configure(req, reply, config, interactiveSignal());
        } catch (e) {
          reply([400, 413, 415].includes(e?.status) ? e.status : 503, {
            error: "Invalid or unavailable Ollama configuration.",
          });
        }
        return true;
      }
      if (!settings.enabled || !settings.baseUrl) {
        reply(503, { error: "Ollama is disabled or unconfigured. Check Providers." });
        return true;
      }
      return provider.route(req, path, reply, interactiveSignal, openStream);
    },
  };
}
