import assert from "node:assert/strict";
import { accessStore } from "../backend/access.mjs";

// Use the real proxy, session checks and streaming writer. Hold only the history GET.
export async function verifyLifecycles(browser, url, fixture) {
  const store = accessStore(fixture.db, false);
  const cookie = store.exchange(fixture.issue("ADMIN"), "ADMIN").split(";")[0];
  const desktop = (method, suffix = "") =>
    fetch(fixture.origin + "/api/week3/sessions" + suffix, {
      method,
      headers: {
        origin: fixture.origin,
        cookie,
        "content-type": "application/json",
      },
      body: method === "POST" ? "{}" : undefined,
    });

  for (const scenario of [
    "draft",
    "stream",
    "expired",
    "withdrawn",
    "deleted-send",
  ]) {
    const { id } = await (await desktop("POST")).json();
    assert.ok(id);
    const page = await browser.newPage({
      viewport: { width: 390, height: 780 },
    });
    page.setDefaultTimeout(12000);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const release = Promise.withResolvers();
    const path = "/api/mobile/chats/" + id;
    const history = page.waitForRequest(url + path);
    let output, signal;
    let runs = 0;
    fixture.config.stream = (upstream) => {
      signal = upstream;
      return new Response(
        new ReadableStream({
          start(controller) {
            output = (event) =>
              controller.enqueue(
                new TextEncoder().encode(
                  "data: " + JSON.stringify(event) + "\n\n",
                ),
              );
            output({ type: "response.output_text.delta", delta: "First part" });
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    };
    try {
      await page.route("**/*", async (route) => {
        const req = route.request();
        if (!req.url().startsWith(url + "/")) return route.abort();
        if (req.url() === url + path) await release.promise;
        if (
          req.url() === url + "/api/mobile/playground" &&
          req.method() === "POST"
        )
          runs++;
        await route.continue();
      });
      await page.goto(url + "/mobile");
      await page.getByLabel("Pairing code").fill(fixture.issue("MOBILE"));
      await button("Pair device").click();
      await history;
      await button("Playground").click();
      const prompt = page.getByLabel("Experiment question");
      await prompt.fill("Synthetic draft");
      if (scenario === "deleted-send") {
        release.resolve();
        await button("Chat").click();
        const message = page.getByLabel("Message", { exact: true });
        await message.fill("Unsent chat question");
        assert.equal((await desktop("DELETE", "/" + id)).status, 200);
        const denied = page.waitForResponse(url + path);
        await button("Send").click();
        assert.equal((await denied).status(), 403);
        await page.getByText(/Conversation unavailable/).waitFor();
        assert.equal(await message.inputValue(), "");
        await button("Playground").click();
        assert.equal(await prompt.inputValue(), "Synthetic draft");
        assert.equal(runs, 0);
        console.log(
          "PASS deleted Chat submission clears only the inaccessible Chat",
        );
        continue;
      }
      if (scenario !== "draft") {
        await button("Run experiment").click();
        await page.getByText("First part", { exact: true }).waitFor();
      }
      const response = page.waitForResponse(url + path);
      if (scenario === "expired") {
        fixture.db.exec(
          "UPDATE client_access SET expires=0 WHERE role='MOBILE'",
        );
        release.resolve();
        assert.equal((await response).status(), 401);
        await page.getByText("Pair this device again").waitFor();
        assert.equal(await prompt.count(), 0);
        assert.equal(await page.locator("nav,.lane").count(), 0);
      } else if (scenario === "withdrawn") {
        release.resolve();
        assert.equal((await response).status(), 200);
        fixture.db.exec(
          "UPDATE client_access SET approvals='[]' WHERE role='MOBILE'",
        );
        await page.getByText(/No agents approved/).waitFor();
        assert.ok(await button("Run experiment").isDisabled());
        assert.equal(await page.getByText("First part").count(), 0);
      } else {
        assert.equal((await desktop("DELETE", "/" + id)).status, 200);
        const catalog = page.waitForResponse(url + "/api/mobile");
        release.resolve();
        assert.equal((await response).status(), 403);
        assert.ok(
          !(await (await catalog).json()).chats.some((c) => c.id === id),
        );
        await button("Select an agent, Fitness coach").waitFor();
        assert.equal(await prompt.inputValue(), "Synthetic draft");
        if (scenario === "stream") {
          assert.ok(await button("Stop").isVisible());
          assert.equal(signal.aborted, false);
          output({
            type: "response.output_text.delta",
            delta: " still flowing",
          });
          await page.getByText("First part still flowing").waitFor();
          output({
            type: "response.completed",
            response: {
              status: "completed",
              output: [
                {
                  type: "message",
                  content: [
                    { type: "output_text", text: "First part still flowing" },
                  ],
                },
              ],
            },
          });
          await page.getByText("Run complete").waitFor();
          assert.ok(
            await page.getByText("First part still flowing").isVisible(),
          );
        }
        await button("Chat").click();
        await page.getByText(/Conversation unavailable/).waitFor();
        await button("Playground").click();
        if (scenario === "draft")
          assert.equal(await prompt.inputValue(), "Synthetic draft");
        else await page.getByText("Run complete").waitFor();
      }
      if (scenario === "expired" || scenario === "withdrawn") {
        if (!signal.aborted)
          await new Promise((resolve, reject) => {
            const timer = setTimeout(
              () => reject(Error("Upstream still active")),
              3000,
            );
            signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
          });
      }
      assert.equal(runs, scenario === "draft" ? 0 : 1);
      console.log("PASS mobile lifecycle", scenario);
    } finally {
      release.resolve();
      fixture.config.stream = undefined;
      await page.close();
    }
  }
}
