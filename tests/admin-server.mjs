// The legacy desktop suites exercise authenticated operations. Give only these
// in-process fixtures a real session cookie, never a production bypass flag.
import { DatabaseSync } from "node:sqlite";
import { accessStore } from "../backend/access.mjs";
import { createSessionServer as start } from "../backend/sessions.mjs";
export function browserSession(accessDb, secure = false) {
  const sessions = accessStore(accessDb, secure);
  const cookie = sessions.exchange(sessions.issue("ADMIN"), "ADMIN").split(";")[0];
  const [name, value] = cookie.split("=");
  return { sessions, cookie, name, value };
}
export function adminCookie(accessDb) {
  return browserSession(accessDb, process.env.APP_ENV === "PROD").cookie;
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
