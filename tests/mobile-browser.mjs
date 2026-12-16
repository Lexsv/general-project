import { verifyLifecycles } from "./mobile-lifecycles.mjs";
import { verifyInteractions } from "./mobile-interactions.mjs";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { once } from "node:events";
import { fixture } from "./mobile-fixture.mjs";

// Inject Playwright from the QA installation. Only change static root and listener in this test.
export async function verifyMobile(chromium) {
  const f = await fixture();
  const source = readFileSync("infrastructure/frontend.mjs", "utf8")
    .replace("resolve('/app/dist')", JSON.stringify(resolve("dist/web")))
    .replace(
      "frontend.listen(8080,'0.0.0.0');",
      "export default frontend.listen(0,'127.0.0.1');",
    );
  process.env.DAY18_BACKEND_URL = f.origin;
  const { default: proxy } = await import(
    "data:text/javascript;base64," + Buffer.from(source).toString("base64")
  );
  if (!proxy.listening) await once(proxy, "listening");
  const url = "http://127.0.0.1:" + proxy.address().port;
  const browser = await chromium.launch({
    channel: "chrome",
    args: ["--disable-background-networking"],
  });
  const dir = process.env.GP_EVIDENCE;
  if (dir) mkdirSync(dir, { recursive: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 780 },
      isMobile: true,
      hasTouch: true,
    });
    page.setDefaultTimeout(9000);
    const traffic = [];
    await page.route("**/*", (r) =>
      r
        .request()
        .url()
        .startsWith(url + "/")
        ? r.continue()
        : r.abort(),
    );
    // Inspect bytes sent by the actual frontend proxy. DevTools can discard
    // consumed streams and responses during history changes and navigation.
    const observe = (req, res) => {
      const path = new URL(req.url, url).pathname;
      if (!path.startsWith("/api/")) return;
      const chunks = [];
      for (const method of ["write", "end"]) {
        const original = res[method];
        res[method] = function (chunk, ...args) {
          if (chunk && typeof chunk !== "function")
            chunks.push(Buffer.from(chunk));
          return original.call(this, chunk, ...args);
        };
      }
      traffic.push(
        new Promise((resolve) =>
          res.once("close", () => {
            resolve({
              path,
              unread: !res.writableFinished || !chunks.length,
              leaked: Buffer.concat(chunks).includes(f.synthetic),
            });
          }),
        ),
      );
    };
    proxy.prependListener("request", observe);
    const pair = async (p, role) => {
      await p.getByLabel("Pairing code").fill(f.issue(role));
      await p.getByRole("button", { name: "Pair device" }).click();
    };
    await page.goto(url + "/mobile");
    await pair(page, "MOBILE");
    const tabs = page.getByRole("navigation").getByRole("button");
    await tabs.first().waitFor();
    assert.deepEqual(await tabs.allTextContents(), ["Chat", "Playground"]);
    assert.equal(
      await page.getByText(/Provider|Vault|Settings|Manage agents/).count(),
      0,
    );
    await page.getByLabel("Message").fill("How can I build a walking habit?");
    await page.setViewportSize({ width: 390, height: 420 });
    await page.getByRole("button", { name: "Send" }).click();
    await page.getByText("A good first step").waitFor();
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForLoadState("networkidle");
    await Promise.all(traffic);
    await page.reload();
    await page.getByText("A good first step").waitFor();
    const capture = async (name) => {
      await page.waitForTimeout(350);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (dir) await page.screenshot({ path: resolve(dir, name + ".png") });
    };
    await capture("chat");
    await tabs.last().click();
    await page
      .getByLabel("Experiment question")
      .fill("How long should my first walk be?");
    await page.getByRole("button", { name: "Run experiment" }).click();
    await page.getByText("15 minutes").waitFor();
    await capture("playground");
    await page.goBack();
    await page.getByText("A good first step").waitFor();
    await page.waitForLoadState("networkidle");
    await Promise.all(traffic);
    await page.goto(url + "/?role=ADMIN#providers");
    await tabs.first().waitFor();
    await page.waitForLoadState("networkidle");
    proxy.off("request", observe);
    const responses = await Promise.all(traffic);
    assert.ok(responses.some((r) => r.path.startsWith("/api/mobile/chats/")));
    assert.ok(responses.some((r) => r.path === "/api/mobile/playground"));
    assert.deepEqual(
      responses.filter((r) => r.unread).map((r) => r.path),
      [],
    );
    assert.ok(
      responses.every(
        (r) => !r.leaked && /^\/api\/(mobile|access)(\/|$)/.test(r.path),
      ),
    );
    console.log("Mobile API responses checked", responses.length);
    const desktop = await browser.newPage();
    await desktop.route("**/*", (r) =>
      r
        .request()
        .url()
        .startsWith(url + "/")
        ? r.continue()
        : r.abort(),
    );
    await desktop.goto(url);
    await pair(desktop, "ADMIN");
    await desktop
      .getByText("Providers", { exact: true })
      .first()
      .click({ timeout: 12000 });
    await desktop
      .getByText("Strategies", { exact: true })
      .first()
      .waitFor({ timeout: 6000 });
    console.log(
      "PASS Chat, Playground, reload, reduced viewport, role spoof, desktop Providers",
    );
    await verifyInteractions(browser, url, page, f);
    await verifyLifecycles(browser, url, f);
  } finally {
    await browser.close();
    proxy.closeAllConnections();
    proxy.close();
    await f.close();
  }
}
