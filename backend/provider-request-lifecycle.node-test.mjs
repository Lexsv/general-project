import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSessionServer } from "../tests/admin-server.mjs";

test("closing an interactive saved-provider request aborts its outbound fetch", { timeout: 5000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "buffered-request-"));
  let onDispatch, onUpstreamAbort;
  const dispatched = new Promise(resolve => { onDispatch = resolve; });
  const upstreamAbort = new Promise(resolve => { onUpstreamAbort = resolve; });
  const fetcher = t.mock.fn((_url, options) => new Promise((_, reject) => {
    options.signal.addEventListener("abort", () => {
      onUpstreamAbort();
      reject(options.signal.reason);
    }, {once:true});
    onDispatch();
  }));
  const server = createSessionServer(join(dir, "test.sqlite"), {
    dataDir: dir,
    credentialStore: {status:async () => true, read:async () => "synthetic-test-value"},
    fetcher,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await server.stopExecutions();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, {recursive:true, force:true});
  });
  const client = new AbortController();
  const pending = fetch(`http://127.0.0.1:${server.address().port}/api/credentials/openai/request`, {
    method:"POST", headers:{"Content-Type":"application/json","Sec-Fetch-Site":"same-origin"}, signal:client.signal,
    body:JSON.stringify({model:"gpt-4o-mini",instructions:"Synthetic role",input:"Synthetic input"}),
  });
  await dispatched;
  client.abort();
  await assert.rejects(pending, {name:"AbortError"});
  await upstreamAbort;
  assert.equal(fetcher.mock.callCount(), 1);
});
