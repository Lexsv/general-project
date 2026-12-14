import { appConfig } from "../shared/app-config.ts";
import { randomUUID } from "node:crypto";
import { registerClient } from "@modelcontextprotocol/sdk/client/auth.js";
import { McpProblem } from "./mcp-configuration.mjs";
import { checkedOAuthUrl } from "./mcp-oauth-network.mjs";

const registrationError = () => new McpProblem("oauth_registration", 401);
const bindingError = () => new McpProblem("oauth_binding", 401);
const confidential = ["client_secret_basic", "client_secret_post"];
const validText = (s, max) =>
  typeof s === "string" &&
  s.length > 0 &&
  s.length <= max &&
  !/[^\x20-\x7e]/.test(s);
const formComponent = (s) => new URLSearchParams({ v: s }).toString().slice(2);

export function registrationBinding(
  r,
  issuer,
  resource,
  redirectUri,
  tokenEndpoint,
) {
  return JSON.stringify([
    r.id,
    r.endpoint,
    issuer,
    resource,
    redirectUri,
    tokenEndpoint,
  ]);
}

export function createOAuthClients(db, store, now = Date.now) {
  // Reserve before POST. A lost DCR response cannot safely be requested again.
  db.exec(`CREATE TABLE IF NOT EXISTS mcp_oauth_clients(
    ref TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES mcp_connections(id) ON DELETE CASCADE,
    binding TEXT NOT NULL, item TEXT NOT NULL, method TEXT NOT NULL, client_id TEXT, expires INTEGER);
    CREATE TABLE IF NOT EXISTS mcp_oauth_client_cleanup(
      item TEXT PRIMARY KEY, connection_id TEXT NOT NULL, ref TEXT NOT NULL)`);
  // Track both sides of a cross-store secret rotation. Even a process exit
  // between a Keychain write and the SQLite commit leaves a removable item.
  const track = db.prepare(
    "INSERT INTO mcp_oauth_client_cleanup VALUES(?,?,?)",
  );
  const untrack = db.prepare(
    "DELETE FROM mcp_oauth_client_cleanup WHERE item=?",
  );
  async function discard(item) {
    await store.forget(item);
    untrack.run(item);
  }
  const lookup = db.prepare("SELECT * FROM mcp_oauth_clients WHERE ref=?");
  const insert =
    db.prepare(`INSERT INTO mcp_oauth_clients(ref,connection_id,binding,item,method)
    SELECT ?,?,?,?,? FROM mcp_connections WHERE id=? AND credential_ref=? AND deletion_pending=0
    ON CONFLICT(ref) DO NOTHING`);
  const remove = db.prepare(
    "DELETE FROM mcp_oauth_clients WHERE ref=? AND item=?",
  );
  const finish = db.prepare(`UPDATE mcp_oauth_clients SET client_id=?,expires=?
    WHERE ref=? AND item=? AND client_id IS NULL AND EXISTS
    (SELECT 1 FROM mcp_connections WHERE id=connection_id AND credential_ref=ref AND deletion_pending=0)`);
  const key = () => "mcp-" + randomUUID();
  function reserve(r, binding, item, method) {
    if (
      !insert.run(
        r.credential_ref,
        r.id,
        binding,
        item,
        method,
        r.id,
        r.credential_ref,
      ).changes
    )
      throw registrationError();
  }
  function current(r, binding, methods) {
    const client = lookup.get(r.credential_ref);
    if (!client) return;
    if (client.binding !== binding) throw bindingError();
    if (
      !client.client_id ||
      !methods.includes(client.method) ||
      (client.expires && client.expires <= now() / 1000)
    )
      throw registrationError();
    return {
      client_id: client.client_id,
      token_endpoint_auth_method: client.method,
    };
  }
  function validate(id, method, secret, expires) {
    if (
      !validText(id, 1024) ||
      (method !== "none" &&
        (!validText(secret, 8192) || id.includes(secret))) ||
      (expires != null &&
        (!Number.isSafeInteger(expires) ||
          expires < 0 ||
          (expires && expires <= now() / 1000)))
    )
      throw registrationError();
  }
  async function register(
    r,
    binding,
    metadata,
    scope,
    redirectUri,
    methods,
    send,
  ) {
    const method = ["none", ...confidential].find((m) => methods.includes(m));
    if (!method || !metadata.registration_endpoint) throw registrationError();
    const item = key();
    reserve(r, binding, item, method);
    let rejected = false;
    try {
      const info = await registerClient(metadata.issuer, {
        metadata,
        scope,
        fetchFn: async (url, init) => {
          if (String(url) !== new URL(metadata.registration_endpoint).href)
            throw bindingError();
          const result = await send(url, init);
          rejected = [400, 401, 403, 404, 405, 415, 422, 429].includes(
            result.status,
          );
          return result;
        },
        clientMetadata: {
          client_name: appConfig.displayTitle,
          application_type: "native",
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: method,
        },
      });
      // RFC 7591 defaults an omitted method to Basic. Retain legacy public
      // registrations which omit both the method and secret.
      const returned =
        info.token_endpoint_auth_method ??
        (info.client_secret === undefined ? "none" : "client_secret_basic");
      if (returned !== method || !info.redirect_uris?.includes(redirectUri))
        throw registrationError();
      validate(
        info.client_id,
        method,
        info.client_secret,
        info.client_secret_expires_at,
      );
      if (method !== "none") await store.save(item, info.client_secret);
      if (
        !finish.run(
          info.client_id,
          info.client_secret_expires_at ?? null,
          r.credential_ref,
          item,
        ).changes
      ) {
        if (method !== "none") await store.forget(item);
        throw registrationError();
      }
      return { client_id: info.client_id, token_endpoint_auth_method: method };
    } catch {
      if (rejected) remove.run(r.credential_ref, item);
      throw registrationError();
    }
  }
  async function provision(r, input) {
    const {
      issuer,
      resource,
      redirectUri,
      tokenEndpoint,
      clientId,
      method,
      clientSecret,
      expiresAt,
    } = input;
    for (const u of [issuer, resource, tokenEndpoint])
      checkedOAuthUrl(u, r.endpoint);
    const redirect = new URL(redirectUri);
    if (
      !confidential.includes(method) ||
      redirect.protocol !== "http:" ||
      !["localhost", "127.0.0.1"].includes(redirect.hostname) ||
      redirect.username ||
      redirect.password ||
      redirect.pathname !== "/api/mcp-connections/oauth/callback" ||
      redirect.href !== redirect.origin + redirect.pathname
    )
      throw registrationError();
    validate(clientId, method, clientSecret, expiresAt);
    const binding = registrationBinding(
      r,
      issuer,
      resource,
      redirectUri,
      tokenEndpoint,
    );
    const old = lookup.get(r.credential_ref);
    if (old && old.binding !== binding) throw bindingError();
    const item = key();
    track.run(item, r.id, r.credential_ref);
    try {
      await store.save(item, clientSecret);
      // A distinct item makes a secret rotation atomic for other backend processes.
      db.exec("BEGIN IMMEDIATE");
      try {
        if (old && !remove.run(r.credential_ref, old.item).changes)
          throw registrationError();
        reserve(r, binding, item, method);
        if (
          !finish.run(clientId, expiresAt ?? null, r.credential_ref, item)
            .changes
        )
          throw registrationError();
        untrack.run(item);
        if (old && old.method !== "none")
          track.run(old.item, r.id, r.credential_ref);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    } catch (error) {
      await discard(item);
      throw error;
    }
    if (old && old.method !== "none") await discard(old.item);
  }
  function authentication(r, grant, methods) {
    const method = grant.clientInformation.token_endpoint_auth_method ?? "none";
    if (!methods.includes(method)) throw registrationError();
    if (method === "none") return undefined;
    const bound = registrationBinding(
      r,
      grant.issuer,
      grant.resource,
      grant.redirectUri,
      grant.metadata.token_endpoint,
    );
    return async (headers, params, url) => {
      const info = current(r, bound, methods);
      if (
        !info ||
        info.client_id !== grant.clientInformation.client_id ||
        info.token_endpoint_auth_method !== method ||
        url.href !== new URL(grant.metadata.token_endpoint).href
      )
        throw bindingError();
      const { item } = lookup.get(r.credential_ref);
      const secret = await store.read(item).catch(() => {
        throw registrationError();
      });
      if (
        lookup.get(r.credential_ref)?.item !== item ||
        !validText(secret, 8192)
      )
        throw registrationError();
      if (method === "client_secret_basic") {
        const pair =
          formComponent(info.client_id) + ":" + formComponent(secret);
        headers.set(
          "Authorization",
          "Basic " + Buffer.from(pair, "ascii").toString("base64"),
        );
      } else if (method === "client_secret_post") {
        params.set("client_id", info.client_id);
        params.set("client_secret", secret);
      } else throw registrationError();
    };
  }
  async function forget(ref) {
    const client = lookup.get(ref);
    if (client) {
      if (client.method !== "none") await store.forget(client.item);
      remove.run(ref, client.item);
    }
    for (const { item } of db
      .prepare("SELECT item FROM mcp_oauth_client_cleanup WHERE ref=?")
      .all(ref))
      await discard(item);
  }
  async function forgetConnection(id) {
    const refs = db
      .prepare(
        `SELECT ref FROM mcp_oauth_clients WHERE connection_id=?
      UNION SELECT ref FROM mcp_oauth_client_cleanup WHERE connection_id=?`,
      )
      .all(id, id);
    for (const { ref } of refs) await forget(ref);
  }
  return {
    current,
    register,
    provision,
    authentication,
    forget,
    forgetConnection,
  };
}
