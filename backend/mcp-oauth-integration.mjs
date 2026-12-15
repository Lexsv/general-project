import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createMcpOAuth } from "./mcp-oauth.mjs";
import { createOAuthClients } from "./mcp-oauth-clients.mjs";
import { createMcpRepository } from "./mcp-repository.mjs";
import { createSessionServer } from "../tests/admin-server.mjs";
import { remote, start, stop } from "./test-fixtures/mcp-peer.mjs";
import { oauthPeer } from "./test-fixtures/mcp-oauth-peer.mjs";
import { randomUUID } from "node:crypto";

async function setup(t) {
  const peer = await remote(t),
    p = await oauthPeer(t, peer.endpoint);
  const app = createSessionServer(":memory:", {
    credentialStore: p.store,
    mcpOptions: { oauth: p.options },
  });
  const base = await start(app);
  t.after(() => stop(app));
  const api = async (path, body) =>
    fetch(
      base + "/api/mcp-connections" + path,
      body === undefined
        ? {}
        : {
            method: "POST",
            headers: {
              origin: base,
              "x-day18-ui": "oauth",
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          },
    );
  const config = {
    ...peer.config,
    auth: { type: "oauth2" },
    endpoint: p.endpoint,
  };
  const response = await api("", config);
  assert.equal(response.status, 201);
  return { peer, p, base, api, config, c: await response.json() };
}

test("explicit authorization uses PKCE, validates callback binding and never reveals token material", async (t) => {
  const { p, c, base, api } = await setup(t);
  const path = "/" + c.connectionId;
  const begin = async () => {
    assert.equal((await p.start(base, c)).status, 200);
    return p.consent();
  };
  assert.equal(p.browserStarts, 0);
  const unauth = await fetch(
    base + "/api/mcp-connections" + path + "/oauth/start",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 1 }),
    },
  );
  assert.equal(unauth.status, 403);
  for (const change of [
    "unknown-state",
    "missing-issuer",
    "wrong-issuer",
    "duplicate-code",
    "denied",
    "expired",
    "cancelled",
  ]) {
    const url = await begin();
    if (change === "unknown-state") url.searchParams.set("state", "fixture");
    if (change === "missing-issuer") url.searchParams.delete("iss");
    if (change === "wrong-issuer") url.searchParams.set("iss", p.origin + "/");
    if (change === "duplicate-code") url.searchParams.append("code", "fixture");
    if (change === "denied") {
      url.searchParams.delete("code");
      url.searchParams.set("error", "access_denied");
    }
    if (change === "expired") p.clock += 601000;
    if (change === "cancelled")
      assert.equal(
        (await api(path + "/oauth/cancel", { revision: 1 })).status,
        200,
      );
    assert.equal((await fetch(url)).status, 400, change);
    assert.equal(p.exchanges, 0);
  }
  const redirected = await begin();
  redirected.hostname = "localhost";
  assert.equal((await fetch(redirected)).status, 400);
  const ok = await begin();
  assert.equal((await fetch(ok)).status, 200);
  assert.equal((await fetch(ok)).status, 400);
  assert.equal(p.exchanges, 1);
  const catalog = await (await api(path)).text();
  assert.ok(!catalog.includes(p.token) && !catalog.includes(p.refresh));
  assert.equal(JSON.parse(catalog).connection.oauth.status, "ready");
  const reveal = await fetch(base + "/api/mcp-connections" + path + "/reveal", {
    method: "POST",
    headers: {
      origin: base,
      "x-day18-ui": "settings",
      "content-type": "application/json",
    },
    body: JSON.stringify({ key: "Authorization", revision: 1 }),
  });
  assert.equal(reveal.status, 400);
  assert.equal(
    (await api(path + "/oauth/disconnect", { revision: 1 })).status,
    200,
  );
  assert.equal((await api(path + "/refresh", {})).status, 401);
  assert.equal(
    (await (await api(path)).json()).connection.oauth.status,
    "disconnected",
  );
  await p.authorize(base, c);
});

test("opaque credentials reach discovery unchanged on consent and refresh without disclosure", async (t) => {
  const { peer, p, base, api, c } = await setup(t);
  const logs = [];
  for (const name of ["log", "info", "warn", "error"])
    t.mock.method(console, name, (...args) => logs.push(args));
  const path = "/" + c.connectionId;
  const stored = [];
  const save = p.store.save;
  t.mock.method(p.store, "save", async (ref, value) => {
    await save(ref, value);
    stored.push(JSON.parse(await p.store.read(ref)).tokens);
  });
  const publicBodies = [];
  for (const [index, token] of [
    "fixture.ABC_01-~/+=",
    "fixture:\"opaque'|part\\two [with spaces];=?!",
    "Z".repeat(8192),
  ].entries()) {
    p.issuedToken = token;
    peer.state.calls.length = 0;
    if (index === 0) {
      assert.ok((await p.start(base, c)).ok);
      const callback = await fetch(await p.consent());
      publicBodies.push(await callback.text());
      assert.ok(callback.ok);
    } else {
      p.clock += 61000;
      const response = await api(path + "/refresh", {});
      publicBodies.push(await response.text());
      assert.ok(response.ok);
    }
    assert.ok(stored.at(-1)?.access_token === token, "credential store round trip");
    assert.ok(stored.at(-1)?.refresh_token === p.refresh, "current rotating grant stored");
    assert.ok(peer.state.calls.includes("initialize") && peer.state.calls.includes("tools/list"));
    publicBodies.push(await (await api(path)).text(), await (await api("")).text());
  }
  assert.equal(p.rotations, 2);
  for (const { access_token, refresh_token } of stored) {
    for (const value of [access_token, refresh_token]) {
      const includesSecret = [...publicBodies, JSON.stringify(logs)].some(text =>
        text.includes(value) || text.includes(JSON.stringify(value).slice(1, -1)));
      assert.ok(!includesSecret, "public responses and application logs omit credentials");
    }
  }
});

test("unusable credentials are rejected before storage or MCP initialization", async (t) => {
  const { peer, p, base, api, c } = await setup(t);
  const save = t.mock.method(p.store, "save");
  for (const invalid of [
    "", null, 123, " ", " leading", "trailing ", "nul\0byte", "a\tb",
    "a\rb", "a\nb", "a\r\nInjected: synthetic", "tail\n", "tail\r\n",
    "del\x7f", "control\x85", "nonascii\u0100", "Z".repeat(8193),
  ]) {
    p.issuedToken = invalid;
    assert.ok((await p.start(base, c)).ok);
    const callback = await fetch(await p.consent());
    assert.ok(!callback.ok);
    const body = await callback.text();
    assert.ok(body === (typeof invalid === "string"
      ? "The OAuth server did not return a usable bearer token."
      : "OAuth authorization is required. Open this MCP connection’s settings and choose Authorize."), "sanitized rejection");
    assert.equal((await (await api("/" + c.connectionId)).json()).connection.oauth.status, "required");
  }
  assert.equal(save.mock.callCount(), 0);
  assert.equal(peer.state.calls.length, 0);
});

test("an unsafe rotated access token requires fresh consent without repeating the exchange", async (t) => {
  const { peer, p, base, api, c } = await setup(t);
  const save = t.mock.method(p.store, "save");
  await p.authorize(base, c);
  const path = "/" + c.connectionId;
  peer.state.calls.length = 0;
  p.clock += 61000;
  p.issuedToken = "fixture\r\nInvalid: header";
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await api(path + "/refresh", {})).status, 401);
    assert.equal((await (await api(path)).json()).connection.oauth.status, "required");
  }
  assert.equal(save.mock.callCount(), 1);
  assert.equal(p.rotations, 1);
  assert.equal(peer.state.calls.length, 0);
  delete p.issuedToken;
  await p.authorize(base, c);
  assert.ok(peer.state.calls.includes("tools/list"));
});

test("discovery rejects conflicting resource, issuer, missing S256 and invalid grants", async (t) => {
  const { p, c, base, api } = await setup(t);
  for (const key of ["badIssuer", "badResource", "noPkce"]) {
    p[key] = true;
    assert.ok(!(await p.start(base, c)).ok, key);
    p[key] = false;
  }
  assert.equal(p.browserStarts, 0);
  for (const key of ["badScope", "badTokenResource"]) {
    p[key] = true;
    await p.start(base, c);
    assert.ok(!(await fetch(await p.consent())).ok, key);
    assert.equal(
      (await (await api("/" + c.connectionId)).json()).connection.oauth.status,
      "required",
    );
    p[key] = false;
  }
});

test("concurrent and restarted clients share one rotated refresh token; revoked grants require interactive authorization", async (t) => {
  const peer = await remote(t),
    p = await oauthPeer(t, peer.endpoint);
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const repo = createMcpRepository(db);
  const config = repo.save(
    randomUUID(),
    { ...peer.config, endpoint: p.endpoint, auth: { type: "oauth2" } },
    "mcp-" + randomUUID(),
    undefined,
    true,
  );
  let service = createMcpOAuth(db, repo, p.store, p.options);
  const redirect = "http://127.0.0.1:5184/api/mcp-connections/oauth/callback";
  p.authorizationUrl = (
    await service.start(config.connectionId, config.revision, redirect)
  ).authorizationUrl;
  await service.callback(await p.consent());
  const publicRow = db.prepare("SELECT * FROM mcp_oauth_status WHERE connection_id=?").get(config.connectionId);
  assert.ok(publicRow.ref === repo.row(config.connectionId).credential_ref);
  const publicData = JSON.stringify([publicRow, repo.row(config.connectionId)]);
  assert.ok(!publicData.includes(p.token) && !publicData.includes(p.refresh));
  await service.close();
  service = createMcpOAuth(db, repo, p.store, p.options);
  t.after(() => service.close());
  for (let cycle = 1; cycle <= 2; cycle++) {
    p.clock += 61000;
    const leases = await Promise.all(
      Array.from({ length: 7 }, () => service.access(config)),
    );
    assert.equal(new Set(leases.map((l) => l.token)).size, 1);
    assert.equal(p.rotations, cycle);
  }
  p.clock += 61000;
  p.revoked = true;
  await assert.rejects(service.access(config), { code: "oauth_required" });
  assert.equal(
    service.status(repo.row(config.connectionId)).status,
    "required",
  );
  await assert.rejects(service.access(config), { code: "oauth_required" });
  assert.equal(p.browserStarts, 0);
});

test("expiry without a refresh token and changed issuer metadata stop unattended discovery", async (t) => {
  const { p, c, base, api } = await setup(t);
  p.noRefresh = true;
  await p.authorize(base, c);
  p.clock += 61000;
  assert.equal((await api("/" + c.connectionId + "/refresh", {})).status, 401);
  assert.equal(p.rotations, 0);
  p.noRefresh = false;
  await p.authorize(base, c);
  p.badIssuer = true;
  p.clock += 61000;
  assert.equal((await api("/" + c.connectionId + "/refresh", {})).status, 401);
  assert.equal(
    (await (await api("/" + c.connectionId)).json()).connection.oauth.status,
    "required",
  );
  assert.equal(p.rotations, 0);
  assert.equal(p.browserStarts, 2);
});

test("well-known fallback and OIDC discovery use an issuer-bound public ID or an advertised metadata client ID", async (t) => {
  const peer = await remote(t),
    p = await oauthPeer(t, peer.endpoint);
  p.staticOnly = true;
  p.noChallenge = true;
  p.oidcOnly = true;
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const repo = createMcpRepository(db);
  const c = repo.save(
    randomUUID(),
    { ...peer.config, endpoint: p.endpoint, auth: { type: "oauth2" } },
    "mcp-" + randomUUID(),
    undefined,
    true,
  );
  const redirect = "http://127.0.0.1:5184/api/mcp-connections/oauth/callback";
  const clientMetadataUrl = "https://client.example/day20.json";
  const service = createMcpOAuth(db, repo, p.store, {
    ...p.options,
    clientMetadataUrl,
  });
  t.after(() => service.close());
  const begin = (registration) =>
    service.start(c.connectionId, c.revision, redirect, registration);
  await assert.rejects(begin(), { code: "oauth_registration" });
  await assert.rejects(
    begin({ clientId: "fixture-client", issuer: p.origin + "/other" }),
    { code: "oauth_binding" },
  );
  p.authorizationUrl = (
    await begin({ clientId: "fixture-client", issuer: p.origin })
  ).authorizationUrl;
  assert.equal(
    new URL(p.authorizationUrl).searchParams.get("scope"),
    "catalog",
  );
  await service.callback(await p.consent());
  await service.disconnect(c.connectionId, c.revision);
  p.metadataClient = clientMetadataUrl;
  p.authorizationUrl = (await begin()).authorizationUrl;
  assert.equal(
    new URL(p.authorizationUrl).searchParams.get("client_id"),
    clientMetadataUrl,
  );
  await service.callback(await p.consent());
  assert.equal(p.registrations, 0);
});

for (const method of ["client_secret_basic", "client_secret_post"]) {
  test(method + " reuses registration across cancelled consent and disconnect; refreshes once", async t => {
    const {p, api, base, c, peer} = await setup(t);
    p.methods = [method];
    p.clientId = "fixture :+/%&";
    let storedItem;
    const save = p.store.save;
    t.mock.method(p.store, "save", async (key, value) => {
      if (value === p.clientSecret) storedItem = key;
      return save(key, value);
    });
    const logs = [];
    for (const name of ["log","info","warn","error"])
      t.mock.method(console,name,(...args) => logs.push(args));
    const path = "/" + c.connectionId;
    assert.ok((await p.start(base,c)).ok);
    const cancelled = await p.consent();
    assert.ok((await api(path + "/oauth/cancel",{revision:1})).ok);
    assert.equal((await fetch(cancelled)).status,400);
    await p.authorize(base,c);
    assert.ok(peer.state.calls.includes("tools/list"));
    assert.ok(!decodeURIComponent(p.authorizationUrl).includes(p.clientSecret));
    assert.ok(!(await (await api(path)).text()).includes(p.clientSecret));
    p.clock += 61000;
    assert.ok((await api(path + "/refresh",{})).ok);
    assert.equal(p.rotations,1);
    assert.ok((await api(path + "/oauth/disconnect",{revision:1})).ok);
    await p.authorize(base,c);
    assert.equal(p.registrations,1);
    assert.ok(storedItem && await p.store.status(storedItem));
    const removed = await fetch(base + "/api/mcp-connections" + path,{method:"DELETE",
      headers:{"content-type":"application/json"},body:JSON.stringify({revision:1})});
    assert.ok(removed.ok);
    assert.equal(await p.store.status(storedItem),false);
    assert.ok(!JSON.stringify(logs).includes(p.clientSecret));
  });
}

test("ambiguous registration is fenced across restart; an approved backend client recovers and rotates", async t => {
  const peer = await remote(t), p = await oauthPeer(t,peer.endpoint);
  p.methods = ["client_secret_basic","client_secret_post"];
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const repo = createMcpRepository(db);
  const c = repo.save(randomUUID(),{...peer.config,endpoint:p.endpoint,auth:{type:"oauth2"}},"mcp-"+randomUUID(),undefined,true);
  const r = repo.row(c.connectionId);
  const redirectUri = "http://127.0.0.1:5184/api/mcp-connections/oauth/callback";
  let service = createMcpOAuth(db,repo,p.store,p.options);
  const begin = () => service.start(c.connectionId,1,redirectUri);
  p.dropRegistration = true;
  await assert.rejects(begin(), {code:"oauth_registration"});
  await service.close();
  service = createMcpOAuth(db,repo,p.store,p.options);
  await assert.rejects(begin(), {code:"oauth_registration"});
  p.staticOnly = true;
  const clients = createOAuthClients(db,p.store,p.options.now);
  const provision = () => clients.provision(r,{issuer:p.origin,resource:p.endpoint,redirectUri,
    tokenEndpoint:p.origin+"/token",clientId:p.clientId,clientSecret:p.clientSecret,method:"client_secret_post"});
  p.registeredMethod = "client_secret_post";
  await provision();
  await assert.rejects(service.start(c.connectionId,1,redirectUri.replace("127.0.0.1","localhost")), {code:"oauth_binding"});
  p.authorizationUrl = (await begin()).authorizationUrl;
  await service.callback(await p.consent());
  const oldItem = db.prepare("SELECT item FROM mcp_oauth_clients").get().item;
  p.clientSecret += " rotated";
  await provision();
  assert.equal(await p.store.status(oldItem),false);
  const publicRows = db.prepare("SELECT * FROM mcp_oauth_clients").all();
  assert.ok(!JSON.stringify(publicRows).includes(p.clientSecret));
  assert.ok(!(await p.store.read(r.credential_ref)).includes(p.clientSecret));
  await service.close();
  service = createMcpOAuth(db,repo,p.store,p.options);
  t.after(() => service.close());
  p.clock += 61000;
  await Promise.all(Array.from({length:8}, () => service.access(c)));
  assert.equal(p.rotations,1);
  p.methods = ["none"];
  p.clock += 61000;
  await assert.rejects(service.access(c));
  await assert.rejects(service.access(c));
  assert.equal(p.tokenAttempts,2);
  assert.equal(p.registrations,1);
});

test("expired and rejected client credentials stop unattended operations before another exchange", async t => {
  for (const expired of [true,false]) {
    const {p,api,base,c} = await setup(t);
    p.methods = ["client_secret_basic"];
    p.secretExpiry = Math.floor(p.clock/1000)+30;
    await p.authorize(base,c);
    if (!expired) {
      p.clientSecret += " revoked";
      p.clock -= 45000;
      p.token = "invalidated-fixture-access";
    }
    p.clock += 61000;
    for (let i=0; i<2; i++) {
      const result = await api("/"+c.connectionId+"/refresh",{});
      assert.equal(result.status,401);
      assert.equal((await (await api("/"+c.connectionId)).json()).connection.oauth.status,"client_required");
    }
    assert.equal(p.tokenAttempts, expired ? 1 : 2);
    assert.equal(p.browserStarts,1);
    assert.equal(p.registrations,1);
    const removed = await fetch(base+"/api/mcp-connections/"+c.connectionId,{
      method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1})});
    assert.ok(removed.ok);
  }
});

test("a persisted legacy public DCR grant refreshes and reauthorizes without a new registration", async t => {
  const peer = await remote(t), p = await oauthPeer(t,peer.endpoint);
  p.methods = ["client_secret_post", "none", "client_secret_basic"];
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const repo = createMcpRepository(db);
  const c = repo.save(randomUUID(),{...peer.config,endpoint:p.endpoint,auth:{type:"oauth2"}},"mcp-"+randomUUID(),undefined,true);
  const r = repo.row(c.connectionId);
  const redirect = "http://127.0.0.1:5184/api/mcp-connections/oauth/callback";
  let service = createMcpOAuth(db,repo,p.store,p.options);
  p.authorizationUrl = (await service.start(r.id,1,redirect)).authorizationUrl;
  await service.callback(await p.consent());
  assert.equal(p.registeredMethod,"none");
  await service.close();
  const legacy = JSON.parse(await p.store.read(r.credential_ref));
  delete legacy.connectionId;
  legacy.clientKind = "dynamic";
  legacy.clientInformation.redirect_uris = [redirect];
  await p.store.save(r.credential_ref,JSON.stringify(legacy));
  db.exec("DROP TABLE mcp_oauth_clients; DROP TABLE mcp_oauth_client_cleanup;");
  service = createMcpOAuth(db,repo,p.store,p.options);
  t.after(() => service.close());
  p.clock += 61000;
  await service.access(c);
  assert.equal(p.rotations,1);
  p.authorizationUrl = (await service.start(r.id,1,redirect)).authorizationUrl;
  await service.callback(await p.consent());
  assert.equal(p.registrations,1);
});
