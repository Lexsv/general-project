import { it, expect } from "vitest";
import { createServer } from "vite";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionServer } from "../tests/admin-server.mjs";
import config from "../vite.config";
it("proxies history and its detail paths to an isolated backend", async () => {
  const route = "/api/knowledge/query-history";
  expect(config.server!.proxy![route]).toBeDefined();
  const dir = await mkdtemp(join(tmpdir(), "history-proxy-")),
    backend = createSessionServer(join(dir, "test.sqlite"), {
      schedulerOptions: { pollMs: 2147483647 },
    });
  let vite: Awaited<ReturnType<typeof createServer>> | undefined;
  await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", resolve));
  try {
    const address = backend.address();
    if (!address || typeof address === "string")
      throw Error("No backend address");
    vite = await createServer({
      configFile: false,
      optimizeDeps: { noDiscovery: true, include: [] },
      server: {
        host: "127.0.0.1",
        port: 0,
        proxy: { [route]: { target: `http://127.0.0.1:${address.port}` } },
      },
    });
    await vite.listen();
    const front = vite.httpServer!.address();
    if (!front || typeof front === "string") throw Error("No frontend address");
    const headers = { "X-Day18-UI": "knowledge" };
    for (const suffix of ["", "/overview"]) {
      const response = await fetch(
        `http://127.0.0.1:${front.port}${route}${suffix}`,
        { headers },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain(
        "application/json",
      );
      const body = await response.json();
      expect(typeof body).toBe("object");
    }
  } finally {
    if (vite) await vite.close();
    await new Promise<void>((resolve, reject) =>
      backend.close((error: Error | undefined) =>
        error ? reject(error) : resolve(),
      ),
    );
  }
}, 15000);
