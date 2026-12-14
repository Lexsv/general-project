import { appConfig } from "../shared/app-config.ts";
import { McpProblem } from "./mcp-configuration.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);
const callbackPath = "/api/mcp-connections/oauth/callback";
async function openSystemBrowser(url) {
  if (process.platform !== "darwin") return false;
  try { await exec("/usr/bin/open",[url],{timeout:5000}); return true; }
  catch { return false; }
}

// Same-origin JSON requests only. Older browsers and some local proxies omit
// Fetch Metadata. A custom header requires a CORS preflight across origins;
// this local server grants no CORS access. Never trust forwarded host headers.
export function localUiRequest(req, action) {
  const {origin, host, "sec-fetch-site":site} = req.headers;
  return /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host ?? "") &&
    ["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress) &&
    (!origin || origin === "http://" + host) && (!site || site === "same-origin") &&
    ((site === "same-origin" && origin) || req.headers["x-day18-ui"] === action);
}

export async function readConfig(req) {
  if (!req.headers["content-type"]?.startsWith("application/json"))
    throw new McpProblem("invalid", 415);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    if ((bytes += chunk.length) > 98304) throw new McpProblem("invalid", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new McpProblem("invalid", 400);
  }
}

export function createMcpRoutes(manager, openBrowser = openSystemBrowser) {
  return async function route(req, path, reply, res) {
    if (path === callbackPath && req.method === "GET") {
      let message = `Authorization completed. Return to ${appConfig.displayTitle}.`;
      let status = 200;
      try {
        if (!req.url.startsWith(callbackPath+"?") || !["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress)) throw new McpProblem("permission",403);
        const discovered = await manager.finishOAuth(new URL(req.url,"http://" + req.headers.host));
        if (!discovered) message = `Authorization completed. Return to ${appConfig.displayTitle} and refresh the MCP catalog.`;
      } catch (error) {
        status = error instanceof McpProblem ? error.status : 400;
        message = error instanceof McpProblem ? error.message : `Authorization could not be completed. Return to ${appConfig.displayTitle}.`;
      }
      res.writeHead(status,{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer",
        "Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'","X-Content-Type-Options":"nosniff"});
      res.end(message);
      return true;
    }
    const match = path.match(
      /^\/api\/mcp-connections(?:\/([a-f0-9-]{36})(\/refresh|\/reveal|\/execution-mode|\/oauth\/(?:start|disconnect|cancel)|\/tools\/([a-f0-9-]{36})(\/watch-policy)?)?)?$/,
    );
    if (!match) return false;
    const [, id, action, toolId, watchPolicy] = match;
    try {
      if (action?.startsWith("/oauth/")) {
        if (req.method !== "POST" || !localUiRequest(req,"oauth") || req.headers["x-day18-ui"] !== "oauth")
          throw new McpProblem("permission",403);
        const body = await readConfig(req);
        if (!Number.isSafeInteger(body?.revision)) throw new McpProblem("invalid",400);
        if (action === "/oauth/start") {
          const {authorizationUrl} = await manager.startOAuth(id,body.revision,"http://" + req.headers.host + callbackPath,body)
            .catch(error => { throw error instanceof McpProblem ? error : new McpProblem("oauth_metadata"); });
          const opened = await openBrowser(authorizationUrl);
          reply(200,opened ? {opened:true} : {opened:false,authorizationUrl});
        } else if (action === "/oauth/cancel") {
          await manager.cancelOAuth(id,body.revision);
          reply(200,{cancelled:true});
        } else reply(200,await manager.disconnectOAuth(id,body.revision));
      } else if (watchPolicy) {
        if (req.method !== "PUT" || !localUiRequest(req,"settings")) throw new McpProblem("permission",403);
        const body = await readConfig(req);
        if (!Number.isSafeInteger(body?.revision) || typeof body.enabled !== "boolean") throw new McpProblem("invalid",400);
        reply(200,manager.configureWatching(id,toolId,body.revision,body.enabled));
      } else if (toolId) {
        if (req.method !== "DELETE" || !localUiRequest(req, "settings")) throw new McpProblem("permission", 403);
        const body = await readConfig(req);
        if (!Number.isSafeInteger(body?.revision) || body.revision < 1) throw new McpProblem("invalid", 400);
        reply(200, await manager.removeTool(id, toolId, body.revision));
      } else if (action === "/execution-mode") {
        if (!localUiRequest(req, "execution-mode") || req.headers["x-day18-ui"] !== "execution-mode")
          throw new McpProblem("permission", 403);
        if (req.method === "GET") reply(200, manager.executionMode(id));
        else if (req.method === "PUT" && req.headers.origin === "http://" + req.headers.host)
          reply(200, manager.saveExecutionMode(id, await readConfig(req)));
        else throw new McpProblem("permission", 403);
      } else if (action === "/reveal") {
        // A deliberate settings interaction on the single-user loopback UI.
        if (req.method !== "POST" || !localUiRequest(req, "settings"))
          throw new McpProblem("permission", 403);
        const body = await readConfig(req);
        if (
          !Number.isSafeInteger(body?.revision) ||
          typeof body?.key !== "string"
        )
          throw new McpProblem("invalid", 400);
        reply(200, await manager.reveal(id, body.revision, body.key));
      } else if (req.method === "GET" && !action)
        reply(200, id ? manager.catalog(id) : manager.list());
      else if (req.method === "DELETE" && id && !action) {
        const body = await readConfig(req);
        if (
          !body ||
          Object.keys(body).length !== 1 ||
          !Number.isSafeInteger(body.revision) ||
          body.revision < 1
        )
          throw new McpProblem("invalid", 400);
        reply(200, await manager.remove(id, body.revision));
      } else if (
        (req.method === "POST" && (!id || action)) ||
        (req.method === "PUT" && id && !action)
      ) {
        const result = action
          ? await manager.refresh(id)
          : await manager.save(id, await readConfig(req));
        reply(id ? 200 : 201, result);
      } else reply(405, { error: "Method not allowed." });
    } catch (error) {
      const issue =
        error instanceof McpProblem ? error : new McpProblem("unknown", 500);
      reply(issue.status, { code: issue.code, error: issue.message });
    }
    return true;
  };
}
