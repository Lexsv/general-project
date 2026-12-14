import { randomBytes } from "node:crypto";
import {
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  extractWWWAuthenticateParams,
  refreshAuthorization,
  selectResourceURL,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { createOAuthClients, registrationBinding } from "./mcp-oauth-clients.mjs";
import { checkedOAuthUrl, oauthNetwork } from "./mcp-oauth-network.mjs";
import { McpProblem } from "./mcp-configuration.mjs";

const required = () => new McpProblem("oauth_required", 401);
function scopes(input) {
  const words = input ? input.split(" ") : [];
  if (
    words.length > 100 ||
    words.some((s) => !/^[\x21\x23-\x5b\x5d-\x7e]{1,200}$/.test(s))
  )
    throw new McpProblem("oauth_scope");
  return [...new Set(words)];
}
function equalScopes(a, b) {
  return a.length === b.length && a.every((s) => b.includes(s));
}
// OAuth response values are opaque. Accept printable ASCII punctuation, while
// bounding the header and rejecting whitespace at either credential boundary.
function checkedAccessToken(value) {
  if (
    typeof value !== "string" || value.length === 0 || value.length > 8192 ||
    /[^\x20-\x7e]/.test(value) || value.startsWith(" ") || value.endsWith(" ")
  )
    throw new McpProblem("oauth_token");
  return value;
}

export function createMcpOAuth(db, repo, store, options = {}) {
  const now = options.now ?? Date.now;
  const clients = createOAuthClients(db, store, now);
  const clientMetadataUrl =
    options.clientMetadataUrl ?? process.env.DAY20_MCP_CLIENT_METADATA_URL;
  db.exec(`CREATE TABLE IF NOT EXISTS mcp_oauth_status(
    connection_id TEXT PRIMARY KEY REFERENCES mcp_connections(id) ON DELETE CASCADE,
    ref TEXT NOT NULL, status TEXT NOT NULL, expires_at INTEGER, generation INTEGER NOT NULL, scope TEXT)`);
  const get = db.prepare(
    "SELECT * FROM mcp_oauth_status WHERE connection_id=? AND ref=?",
  );
  const put =
    db.prepare(`INSERT INTO mcp_oauth_status VALUES(?,?,?,?,1,?) ON CONFLICT(connection_id) DO UPDATE SET
    ref=excluded.ref,status=excluded.status,expires_at=excluded.expires_at,generation=generation+1,scope=excluded.scope`);
  const claim = db.prepare(
    "UPDATE mcp_oauth_status SET status='required',generation=generation+1 WHERE connection_id=? AND ref=? AND generation=? AND status=?",
  );
  const pending = new Map(),
    locks = new Map();
  let closed = false;
  function locked(id, work) {
    const task = (locks.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(work);
    locks.set(id, task);
    return task.finally(() => {
      if (locks.get(id) === task) locks.delete(id);
    });
  }
  function row(id, revision) {
    const r = repo.row(id);
    if (
      closed ||
      r.deletion_pending ||
      !r.credential_ref ||
      JSON.parse(r.auth).type !== "oauth2" ||
      r.revision !== revision
    )
      throw new McpProblem("conflict", 409);
    return r;
  }
  function state(r) {
    return get.get(r.id, r.credential_ref);
  }
  function mark(r, status, expires = null, scope = null) {
    row(r.id, r.revision);
    put.run(r.id, r.credential_ref, status, expires, scope);
  }
  function forgetPending(id) {
    for (const [key, p] of pending)
      if (p.r.id === id || p.deadline <= now()) {
        clearTimeout(p.timer);
        pending.delete(key);
      }
  }
  function status(r) {
    const s = state(r);
    const status =
      s?.status === "pending" &&
      ![...pending.values()].some(
        (p) =>
          p.r.id === r.id && p.r.revision === r.revision && p.deadline > now(),
      )
        ? "required"
        : s?.status === "ready" &&
            s.expires_at !== null &&
            s.expires_at <= now()
          ? "expired"
          : (s?.status ?? "disconnected");
    return { status, expiresAt: s?.expires_at ?? null };
  }
  function tokenError(r, error) {
    if (error?.code === "oauth_registration" || ["invalid_client", "unauthorized_client"].includes(error?.errorCode)) {
      mark(r, "client_required");
      return new McpProblem("oauth_registration", 401);
    }
    return error instanceof McpProblem ? error : required();
  }
  function tokenFetch(grant, send) {
    return async (url, init) => {
      if (String(url) !== new URL(grant.metadata.token_endpoint).href)
        throw new McpProblem("oauth_metadata");
      const response = await send(url, init);
      if (response.ok) {
        const json = await response.clone().json();
        const audience = Array.isArray(json.aud) ? json.aud : [json.aud];
        if (
          (json.resource !== undefined && json.resource !== grant.resource) ||
          (json.aud !== undefined && !audience.includes(grant.resource)) ||
          (json.issuer !== undefined && json.issuer !== grant.issuer)
        )
          throw new McpProblem("oauth_binding");
      }
      return response;
    };
  }
  async function saveTokens(r, grant, tokens) {
    const accessToken = checkedAccessToken(tokens.access_token);
    if (tokens.token_type?.toLowerCase() !== "bearer" ||
        (tokens.expires_in !== undefined &&
          (!Number.isSafeInteger(tokens.expires_in) || tokens.expires_in <= 0)))
      throw new McpProblem("oauth_token");
    if (tokens.scope !== undefined && !equalScopes(scopes(tokens.scope), scopes(grant.scope)))
      throw new McpProblem("oauth_scope");
    const expiresAt =
      tokens.expires_in === undefined ? null : now() + tokens.expires_in * 1000;
    if (expiresAt !== null && !Number.isSafeInteger(expiresAt))
      throw new McpProblem("oauth_token");
    const value = JSON.stringify({
      ...grant,
      tokens: {
        access_token: accessToken,
        refresh_token: tokens.refresh_token,
      },
      expiresAt,
    });
    if (Buffer.byteLength(value) > 40000) throw new McpProblem("credential");
    row(r.id, r.revision);
    await store.save(r.credential_ref, value);
    try {
      mark(r, "ready", expiresAt, grant.scope);
    } catch (error) {
      let retained = false;
      try {
        const current = repo.row(r.id);
        retained =
          !current.deletion_pending &&
          current.credential_ref === r.credential_ref;
      } catch (failure) {
        if (failure.code !== "missing") throw failure;
      }
      if (!retained) await store.forget(r.credential_ref);
      throw error;
    }
  }
  async function start(id, revision, redirectUri, registration = {}) {
    return locked(id, async () => {
      const r = row(id, revision);
      forgetPending(id);
      const send = oauthNetwork(r, options);
      const challenge = await send(r.endpoint, {
        challengeOnly: true,
        headers: { Accept: "application/json, text/event-stream" },
      });
      const { resourceMetadataUrl, scope: challenged } = [401, 403].includes(
        challenge.status,
      )
        ? extractWWWAuthenticateParams(challenge)
        : {};
      const resourceMeta = await discoverOAuthProtectedResourceMetadata(
        r.endpoint,
        { resourceMetadataUrl },
        send,
      );
      await selectResourceURL(r.endpoint, {}, resourceMeta);
      const resource = resourceMeta.resource;
      const resourceUrl = checkedOAuthUrl(resource, r.endpoint);
      if (
        resourceUrl.search &&
        resourceUrl.search !== new URL(r.endpoint).search
      )
        throw new McpProblem("oauth_binding");
      const issuer = resourceMeta.authorization_servers?.[0];
      if (!issuer || checkedOAuthUrl(issuer, r.endpoint).search)
        throw new McpProblem("oauth_metadata");
      // The SDK OIDC schema can strip RFC 9207 extension fields.
      let requireIssuer = false;
      const discovered = await discoverAuthorizationServerMetadata(issuer, {
        fetchFn: async (url, init) => {
          const res = await send(url, init);
          if (res.ok)
            requireIssuer =
              (await res.clone().json())
                .authorization_response_iss_parameter_supported === true;
          return res;
        },
      });
      if (
        discovered?.issuer !== issuer ||
        !discovered.code_challenge_methods_supported?.includes("S256") ||
        !discovered.response_types_supported?.includes("code")
      )
        throw new McpProblem("oauth_metadata");
      const methods = discovered.token_endpoint_auth_methods_supported ?? ["none"];
      for (const url of [
        discovered.authorization_endpoint,
        discovered.token_endpoint,
        discovered.registration_endpoint,
      ].filter(Boolean))
        checkedOAuthUrl(url, r.endpoint);
      const metadata = {
        issuer,
        authorization_endpoint: discovered.authorization_endpoint,
        token_endpoint: discovered.token_endpoint,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported:
          discovered.token_endpoint_auth_methods_supported,
      };
      const requested = scopes(
        challenged ?? resourceMeta.scopes_supported?.join(" ") ?? "",
      );
      let previous;
      if (state(r) && (await store.status(r.credential_ref))) {
        const saved = JSON.parse(await store.read(r.credential_ref));
        if (saved.issuer === issuer && saved.endpoint === r.endpoint &&
            saved.resource === resource && saved.redirectUri === redirectUri &&
            saved.metadata?.token_endpoint === discovered.token_endpoint)
          previous = saved;
      }
      const scope = [
        ...new Set([
          ...requested,
          ...(previous ? scopes(state(r).scope) : []),
          ...(discovered.scopes_supported?.includes("offline_access")
            ? ["offline_access"]
            : []),
        ]),
      ].join(" ");
      const binding = registrationBinding(r, issuer, resource, redirectUri, metadata.token_endpoint);
      let clientInformation;
      let clientKind = "registered";
      if (registration.clientId) {
        if (
          registration.issuer !== issuer ||
          typeof registration.clientId !== "string" ||
          registration.clientId.length > 1024
        )
          throw new McpProblem("oauth_binding");
        clientInformation = {
          client_id: registration.clientId,
          token_endpoint_auth_method: "none",
        };
      } else if ((clientInformation = clients.current(r, binding, methods))) {
        clientKind = "stored";
      } else if (previous && ["registered","dynamic"].includes(previous.clientKind) &&
                 methods.includes("none")) {
        clientKind = previous.clientKind;
        clientInformation = previous.clientInformation;
      } else if (
        methods.includes("none") && clientMetadataUrl &&
        discovered.client_id_metadata_document_supported
      ) {
        clientKind = "metadata";
        const cimd = new URL(clientMetadataUrl);
        if (
          cimd.protocol !== "https:" ||
          cimd.pathname === "/" ||
          cimd.username ||
          cimd.password ||
          cimd.hash ||
          cimd.search
        )
          throw new McpProblem("oauth_registration");
        clientInformation = {
          client_id: cimd.href,
          token_endpoint_auth_method: "none",
        };
      } else {
        clientInformation = await clients.register(r, binding, discovered, scope, redirectUri, methods, send);
        clientKind = "stored";
      }
      if (!methods.includes(clientInformation.token_endpoint_auth_method ?? "none"))
        throw new McpProblem("oauth_registration");
      const stateKey = randomBytes(32).toString("base64url");
      const { authorizationUrl, codeVerifier } = await startAuthorization(
        issuer,
        {
          metadata,
          clientInformation,
          scope,
          resource,
          state: stateKey,
          redirectUrl: redirectUri,
        },
      );
      const grant = {
        connectionId: r.id,
        issuer,
        metadata,
        resource,
        scope,
        clientInformation,
        endpoint: r.endpoint,
        redirectUri,
        clientKind,
        resourceMetadataUrl: resourceMetadataUrl?.href,
      };
      mark(r, "pending", null, scope);
      const timer = setTimeout(() => pending.delete(stateKey), 600000);
      timer.unref();
      pending.set(stateKey, {
        r,
        grant,
        codeVerifier,
        requireIssuer,
        redirectUri,
        deadline: now() + 600000,
        generation: state(r).generation,
        timer,
      });
      return { authorizationUrl: authorizationUrl.href };
    });
  }
  async function callback(url) {
    const params = url.searchParams;
    const p = pending.get(params.get("state"));
    if (!p || params.getAll("state").length !== 1)
      throw new McpProblem("oauth_callback", 400);
    pending.delete(params.get("state"));
    clearTimeout(p.timer);
    return locked(p.r.id, async () => {
      const { r, grant } = p;
      row(r.id, r.revision);
      if (!claim.run(r.id, r.credential_ref, p.generation, "pending").changes)
        throw new McpProblem("oauth_callback", 400);
      if (
        p.deadline <= now() ||
        url.origin + url.pathname !== p.redirectUri ||
        params.getAll("iss").length > 1 ||
        (params.has("iss")
          ? params.get("iss") !== grant.issuer
          : p.requireIssuer)
      )
        throw new McpProblem("oauth_callback", 400);
      if (params.has("error")) throw new McpProblem("oauth_denied", 400);
      if (!params.get("code") || params.getAll("code").length !== 1)
        throw new McpProblem("oauth_callback", 400);
      const tokens = await exchangeAuthorization(grant.issuer, {
        ...grant,
        addClientAuthentication: clients.authentication(r, grant, grant.metadata.token_endpoint_auth_methods_supported ?? ["none"]),
        authorizationCode: params.get("code"),
        codeVerifier: p.codeVerifier,
        redirectUri: p.redirectUri,
        fetchFn: tokenFetch(grant, oauthNetwork(r, options)),
      }).catch((error) => {
        throw tokenError(r, error);
      });
      await saveTokens(r, grant, tokens);
      return r.id;
    });
  }
  async function access(config) {
    return locked(config.connectionId, async () => {
      const r = row(config.connectionId, config.revision),
        s = state(r);
      if (s?.status === "client_required") throw new McpProblem("oauth_registration", 401);
      if (!s || !["ready", "expired"].includes(s.status)) throw required();
      let grant;
      try {
        grant = JSON.parse(await store.read(r.credential_ref));
      } catch {
        throw new McpProblem("credential");
      }
      row(r.id, r.revision);
      if (state(r)?.generation !== s.generation) throw required();
      if (
        (grant.connectionId !== undefined && grant.connectionId !== r.id) ||
        grant.endpoint !== r.endpoint ||
        grant.metadata.issuer !== grant.issuer
      )
        throw new McpProblem("oauth_binding");
      if (
        s.status === "expired" ||
        (grant.expiresAt !== null && grant.expiresAt <= now())
      ) {
        if (!grant.tokens.refresh_token) {
          mark(r, "required", null, grant.scope);
          throw required();
        }
        const send = oauthNetwork(r, options);
        const metadataUrl = grant.resourceMetadataUrl;
        let resource, latest;
        try {
          resource = await discoverOAuthProtectedResourceMetadata(
            r.endpoint,
            { resourceMetadataUrl: metadataUrl && new URL(metadataUrl) },
            send,
          );
          latest = await discoverAuthorizationServerMetadata(grant.issuer, {
            fetchFn: send,
          });
        } catch {
          throw new McpProblem("transport", 503);
        }
        if (
          resource.resource !== grant.resource ||
          !resource.authorization_servers?.includes(grant.issuer) ||
          latest?.issuer !== grant.issuer ||
          latest.token_endpoint !== grant.metadata.token_endpoint
        ) {
          mark(r, "required", null, grant.scope);
          throw required();
        }
        // A crash or lost response after exchange can consume a rotating refresh token.
        // Persist the interlock immediately before sending it.
        row(r.id, r.revision);
        if (!claim.run(r.id, r.credential_ref, s.generation, s.status).changes)
          throw required();
        try {
          const tokens = await refreshAuthorization(grant.issuer, {
            ...grant,
            addClientAuthentication: clients.authentication(r, grant, latest.token_endpoint_auth_methods_supported ?? ["none"]),
            refreshToken: grant.tokens.refresh_token,
            fetchFn: tokenFetch(grant, send),
          });
          await saveTokens(r, grant, tokens);
          grant.tokens = tokens;
        } catch (error) {
          const issue = tokenError(r, error);
          throw issue.code === "oauth_registration" ? issue : required();
        }
      }
      row(r.id, r.revision);
      return {
        token: checkedAccessToken(grant.tokens.access_token),
        generation: state(r).generation,
        resource: grant.resource,
      };
    });
  }
  function rejected(config, generation, response, afterRefresh = false) {
    const r = row(config.connectionId, config.revision),
      s = state(r);
    if (s?.generation !== generation) return;
    const { scope, error } = extractWWWAuthenticateParams(response);
    if (response.status === 401)
      mark(r, afterRefresh ? "required" : "expired", 0, s.scope);
    else if (error === "insufficient_scope")
      mark(
        r,
        "required",
        null,
        [...new Set([...scopes(s.scope), ...scopes(scope)])].join(" "),
      );
  }
  return {
    start,
    callback,
    access,
    rejected,
    status,
    forgetPending,
    forgetRegistration: clients.forget,
    forgetConnectionRegistrations: clients.forgetConnection,
    cancel(id, revision) {
      return locked(id, () => {
        const r = row(id, revision);
        forgetPending(id);
        if (state(r)?.status === "pending") mark(r, "required");
      });
    },
    disconnect(id, revision) {
      return locked(id, async () => {
        const r = row(id, revision);
        forgetPending(id);
        mark(r, "disconnected");
        await store.forget(r.credential_ref);
      });
    },
    async close() {
      closed = true;
      for (const p of pending.values()) clearTimeout(p.timer);
      pending.clear();
      await Promise.allSettled([...locks.values()]);
    },
  };
}
