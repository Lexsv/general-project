import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { createSessionServer } from "../backend/sessions.mjs";

test("version reflects the backend artifact and respects the origin guard", async t => {
  const server = createSessionServer(":memory:");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/version`;
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    environment: "STAGE",
    version: readFileSync(new URL("../backend/VERSION", import.meta.url), "utf8").trim(),
  });
  assert.equal((await fetch(url, {headers: {origin: "https://example.org"}})).status, 403);
});
