import { readFileSync } from "node:fs";
import {ragRoute} from "./shared/knowledge-rag-config.ts";
import {indexRoute} from "./shared/embedding-config.ts";
import { chunkRoute } from "./shared/knowledge-chunk-config.ts";
import { appConfig, localServer } from "./shared/app-config.ts";
import { ingestionConfig } from "./shared/knowledge-ingestion.ts";
import { aiConfigurationRoute } from "./shared/ai-configuration-contract.ts";
import { defineConfig } from "vite";

// Provider routes use a fixed upstream; session metadata stays on the loopback backend.
const productVersion = readFileSync("VERSION", "utf8").trim();
if (productVersion !== readFileSync("web/VERSION", "utf8").trim())
  throw new Error("Web version differs from VERSION");

export default defineConfig({
  root: process.env.VITEST ? "." : "web",
  cacheDir: process.env.VITEST ? ".vite" : "../.vite",
  build: { outDir: "../dist/web", emptyOutDir: true },
  define: { __WEB_VERSION__: JSON.stringify(productVersion) },
  plugins: [{
    name: "challenge-page-title",
    transformIndexHtml: (html) => ({
      html: html.replace("__CHALLENGE_TITLE__", appConfig.displayTitle),
      tags: [{ tag: "meta", attrs: { name: "application-name", content: appConfig.name }, injectTo: "head" }, { tag: "meta", attrs: { name: "web-version", content: productVersion }, injectTo: "head" }],
    }),
  }],
  server: {
    host: localServer.host,
    port: localServer.uiPort,
    strictPort: true,
    fs: { allow: [".."], deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/data/**", "**/credentials/**", "**/*.db*", "**/*.sqlite*", "**/day29-results.json", "**/day29-report.md"] },
    proxy: {
      "^/__d5_opencode_console/(chat/completions|responses|models)$": {
        target: "https://opencode.ai",
        // The development proxy shares the UI origin. Session cookies stay local.
        configure(proxy) {
          proxy.on("proxyReq", request => request.removeHeader("cookie"));
          proxy.on("proxyRes", response => { delete response.headers["set-cookie"]; });
        },
        changeOrigin: true,
        rewrite: (path) => path === "/__d5_opencode_console/models" ? "/inference/v1/models" : path.replace(/^\/__d5_opencode_console\//, "/inference/openai/v1/"),
      },
      "/api/monitoring": { target: localServer.apiOrigin },
      "/api/access": { target: localServer.apiOrigin },
      "/api/mobile": { target: localServer.apiOrigin },
      "/api/version": { target: localServer.apiOrigin },
      "/api/providers": { target: localServer.apiOrigin },
      "/api/experiments": { target: localServer.apiOrigin },
      [aiConfigurationRoute]: { target: localServer.apiOrigin },
      "/api/credentials": { target: localServer.apiOrigin },
      [ragRoute]: { target: localServer.apiOrigin },
      "/api/knowledge/query-history": { target: localServer.apiOrigin },
      "/api/knowledge/explorer": { target: localServer.apiOrigin },
      "/api/knowledge/chunk-approval": { target: localServer.apiOrigin },
      [indexRoute]: { target: localServer.apiOrigin },
      [chunkRoute]: { target: localServer.apiOrigin },
      [ingestionConfig.route]: { target: localServer.apiOrigin },
      "/api/users": { target: localServer.apiOrigin },
      "/api/worker-templates": { target: localServer.apiOrigin },
      "/api/worker-sessions": { target: localServer.apiOrigin },
      "/api/week4/sessions": { target: localServer.apiOrigin },
      "/api/week3/sessions": { target: localServer.apiOrigin },
      "/api/sessions": { target: localServer.apiOrigin },
      "/api/scheduler": { target: localServer.apiOrigin },
      "/api/notifications": { target: localServer.apiOrigin },
      "/api/mcp-connections": { target: localServer.apiOrigin },
      "/api/functions": { target: localServer.apiOrigin },
    },
  },
});
