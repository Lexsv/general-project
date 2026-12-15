// The legacy desktop suites exercise authenticated operations. Give only these
// in-process fixtures a real session cookie, never a production bypass flag.
import { DatabaseSync } from "node:sqlite";
import { accessStore } from "../backend/access.mjs";
import { createSessionServer as start } from "../backend/sessions.mjs";
export function adminCookie(accessDb) {
  const store = accessStore(accessDb, process.env.APP_ENV === "PROD");
  return store.exchange(store.issue("ADMIN"), "ADMIN").split(";")[0];
}
export function createSessionServer(path, options) {
  const accessDb = new DatabaseSync(":memory:");
  const cookie = adminCookie(accessDb);
  const server = start(path, { ...options, accessDb });
  server.prependListener("request", (req) => {
    req.headers.cookie ??= cookie;
  });
  server.once("close", () => accessDb.close());
  return server;
}
