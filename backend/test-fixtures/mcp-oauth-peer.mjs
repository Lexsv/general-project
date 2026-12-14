import { createServer, request } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { start, stop } from "./mcp-peer.mjs";

// Disposable issuer and resource gate in front of a controlled MCP peer.
export async function oauthPeer(t, upstream) {
  const secrets = new Map(),
    codes = new Map();
  const p = {
    methods: ["none"],
    clientId: "fixture-client",
    clientSecret: "synthetic :+/&=%",
    tokenAttempts: 0,
    exchanges: 0,
    rotations: 0,
    browserStarts: 0,
    registrations: 0,
    lifetime: 60,
    clock: Date.now(),
  };
  const store = {
    async read(k) {
      if (!secrets.has(k)) throw Error("Missing fixture credential");
      return secrets.get(k);
    },
    async save(k, v) {
      secrets.set(k, v);
    },
    async forget(k) {
      secrets.delete(k);
    },
    async status(k) {
      return secrets.has(k);
    },
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, p.origin);
    const json = (value, status = 200) =>
      res
        .writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(value));
    const body = async () => {
      let data = "";
      for await (const c of req) data += c;
      return data;
    };
    if (
      url.pathname === "/metadata" ||
      url.pathname.startsWith("/.well-known/oauth-protected-resource")
    )
      return json({
        resource: p.badResource ? p.origin + "/elsewhere" : p.endpoint,
        authorization_servers: [p.origin],
        scopes_supported: ["catalog"],
      });
    if (
      (url.pathname === "/.well-known/oauth-authorization-server" &&
        !p.oidcOnly) ||
      url.pathname === "/.well-known/openid-configuration"
    )
      return json({
        issuer: p.badIssuer ? p.origin + "/other" : p.origin,
        authorization_endpoint: p.origin + "/authorize",
        token_endpoint: p.origin + "/token",
        ...(!p.staticOnly && { registration_endpoint: p.origin + "/register" }),
        response_types_supported: ["code"],
        jwks_uri: p.origin + "/jwks",
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        client_id_metadata_document_supported: !!p.metadataClient,
        token_endpoint_auth_methods_supported: p.methods,
        code_challenge_methods_supported: p.noPkce ? [] : ["S256"],
        authorization_response_iss_parameter_supported: true,
      });
    if (url.pathname === "/register") {
      const meta = JSON.parse(await body());
      if (meta.application_type !== "native")
        return json({ error: "invalid_client_metadata" }, 400);
      p.registrations++;
      if (p.dropRegistration) return res.destroy();
      const method = meta.token_endpoint_auth_method;
      if (!p.methods.includes(method)) return json({error:"invalid_client_metadata"},400);
      p.registeredMethod = method;
      return json({ ...meta, client_id: p.clientId,
        ...(method !== "none" && {client_secret:p.clientSecret,client_secret_expires_at:p.secretExpiry ?? 0}) }, 201);
    }
    if (url.pathname === "/authorize") {
      const q = url.searchParams,
        redirect = new URL(q.get("redirect_uri"));
      if (
        q.get("resource") !== p.endpoint ||
        q.get("code_challenge_method") !== "S256"
      )
        return json({}, 400);
      const code = randomUUID();
      codes.set(code, {
        challenge: q.get("code_challenge"),
        redirect: redirect.href,
        scope: q.get("scope"),
      });
      redirect.search = new URLSearchParams({
        code,
        state: q.get("state"),
        iss: p.origin,
      });
      return res.writeHead(302, { location: redirect.href }).end();
    }
    if (url.pathname === "/token") {
      const params = new URLSearchParams(await body());
      p.tokenAttempts++;
      const id = p.metadataClient || p.clientId;
      const method = p.registeredMethod ?? "none";
      const basic = req.headers.authorization;
      const bodyId = params.get("client_id"), bodySecret = params.get("client_secret");
      let authenticated = !basic && bodyId === id && bodySecret === null;
      if (method === "client_secret_post")
        authenticated = !basic && bodyId === id && bodySecret === p.clientSecret;
      if (method === "client_secret_basic") {
        const [user, password, extra] = Buffer.from((basic ?? "").slice(6), "base64").toString("ascii").split(":");
        const decode = s => new URLSearchParams("v=" + s).get("v");
        authenticated = basic?.startsWith("Basic ") && extra === undefined && bodyId === null &&
          bodySecret === null && decode(user) === id && decode(password) === p.clientSecret;
      }
      if (!authenticated) return json({error:"invalid_client"},401);
      if (params.get("resource") !== p.endpoint) return json({error:"invalid_target"},400);
      if (params.get("grant_type") === "refresh_token") {
        if (
          p.revoked ||
          !p.refresh ||
          params.get("refresh_token") !== p.refresh
        )
          return json({ error: "invalid_grant" }, 400);
        p.rotations++;
      } else {
        const code = codes.get(params.get("code"));
        codes.delete(params.get("code"));
        if (
          !code ||
          params.get("redirect_uri") !== code.redirect ||
          createHash("sha256")
            .update(params.get("code_verifier"))
            .digest("base64url") !== code.challenge
        )
          return json({ error: "invalid_grant" }, 400);
        p.exchanges++;
        p.scope = code.scope;
      }
      p.token = Object.hasOwn(p, "issuedToken")
        ? p.issuedToken
        : "fixture:access|'" + randomUUID();
      p.refresh = "fixture-refresh-" + randomUUID();
      return json({
        token_type: "Bearer",
        access_token: p.token,
        ...(!p.noRefresh && { refresh_token: p.refresh }),
        expires_in: p.lifetime,
        scope: p.badScope ? "excess" : p.scope,
        resource: p.badTokenResource ? p.origin + "/wrong" : p.endpoint,
      });
    }
    if (url.pathname !== "/mcp") return json({}, 404);
    if (!p.token || req.headers.authorization !== "Bearer " + p.token)
      return res
        .writeHead(
          401,
          p.noChallenge
            ? {}
            : {
                "www-authenticate":
                  'Bearer resource_metadata="' +
                  p.origin +
                  '/metadata", scope="tools"',
              },
        )
        .end();
    const headers = { ...req.headers, host: new URL(upstream).host };
    delete headers.authorization;
    const proxy = request(
      upstream,
      { method: req.method, headers },
      (incoming) => {
        res.writeHead(incoming.statusCode, incoming.headers);
        incoming.pipe(res);
        incoming.on("error", () => res.destroy());
        res.on("close", () => incoming.destroy());
      },
    );
    proxy.on("error", () => res.destroy());
    req.pipe(proxy);
  });
  p.origin = await start(server);
  p.endpoint = p.origin + "/mcp";
  t.after(() => stop(server));
  p.store = store;
  p.options = {
    now: () => p.clock,
    openBrowser: async (url) => {
      p.browserStarts++;
      p.authorizationUrl = url;
      return true;
    },
  };
  p.start = async (base, connection) => {
    const r = await fetch(
      base + "/api/mcp-connections/" + connection.connectionId + "/oauth/start",
      {
        method: "POST",
        headers: {
          origin: base,
          "x-day18-ui": "oauth",
          "content-type": "application/json",
        },
        body: JSON.stringify({ revision: connection.revision }),
      },
    );
    return r;
  };
  p.consent = async () => {
    const r = await fetch(p.authorizationUrl, { redirect: "manual" });
    assert.equal(r.status, 302);
    return new URL(r.headers.get("location"));
  };
  p.authorize = async (base, c) => {
    assert.equal((await p.start(base, c)).status, 200);
    const response = await fetch(await p.consent());
    assert.equal(response.status, 200, await response.text());
  };
  return p;
}
