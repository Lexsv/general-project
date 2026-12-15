import assert from "node:assert/strict";

// Called by verifyMobile with an isolated backend, Chrome and the built frontend.
export async function verifyInteractions(browser, url, paired, fixture) {
  const button = (p, name) => p.getByRole("button", { name, exact: true });
  const lane = paired.locator(".lane");
  let stream;
  const aborted = Promise.withResolvers();
  fixture.config.stream = (signal) =>
    new Response(
      new ReadableStream({
        start(controller) {
          stream = controller;
          signal.addEventListener("abort", () => aborted.resolve(), {
            once: true,
          });
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  const delta = (text) =>
    stream.enqueue(
      new TextEncoder().encode(
        "data: " +
          JSON.stringify({ type: "response.output_text.delta", delta: text }) +
          "\n\n",
      ),
    );
  await paired.getByLabel("Message", { exact: true }).fill("Stream slowly");
  await button(paired, "Send").click();
  await button(paired, "Stop").waitFor();
  for (let i = 0; !stream && i < 100; i++) await paired.waitForTimeout(50);
  assert.ok(stream);
  delta("A line of text.\n\n".repeat(55) + "end one!");
  await paired.getByText("end one!").waitFor();
  const gap = () =>
    lane.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  assert.ok((await gap()) < 2);
  await lane.evaluate((el) => (el.scrollTop = 20));
  await paired.waitForTimeout(100);
  delta("\n\nNext paragraph.\n\n".repeat(12) + "end two!");
  await paired.getByText("end two!").waitFor();
  assert.ok((await gap()) > 48);
  assert.ok((await lane.evaluate((el) => el.scrollTop)) < 25);
  await button(paired, "Stop").click();
  await button(paired, "Check conversation").waitFor();
  await Promise.race([
    aborted.promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(Error("Upstream did not abort")), 3000),
    ),
  ]);
  fixture.config.stream = undefined;
  console.log("PASS streaming near bottom, manual scroll and cancellation");
  const p = await browser.newPage({
    viewport: { width: 390, height: 780 },
    hasTouch: true,
    isMobile: true,
  });
  p.setDefaultTimeout(6000);
  const b = (name) => button(p, name);
  let pairedRole = null,
    attempts = 0,
    posts = 0,
    failB = false,
    commit = false,
    runs = 0,
    agents = true;
  const long = "Evening walks ".repeat(9).trim();
  const wide =
    "\n\n~~~\n" +
    "wide".repeat(80) +
    "\n~~~\n\n|Left|Right|\n|---|---|\n|" +
    "wide".repeat(80) +
    "|10|";
  const messages = {
    A: [{ role: "assistant", text: "A only" + wide }],
    B: [{ role: "assistant", text: "B only" }],
  };
  const gate = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  await p.route("**/*", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (!req.url().startsWith(url + "/")) return route.abort();
    if (!path.startsWith("/api/")) return route.continue();
    const reply = (json, status = 200) => route.fulfill({ status, json });
    if (path === "/api/access") return reply({ role: pairedRole });
    if (path === "/api/access/mobile") {
      attempts++;
      if (attempts === 1) {
        await gate.promise;
        return reply({}, 403);
      }
      pairedRole = "MOBILE";
      return reply({ role: pairedRole });
    }
    if (!pairedRole) return reply({}, 401);
    if (path === "/api/mobile")
      return reply({
        chats: [
          { id: "A", title: long },
          { id: "B", title: "B" },
        ],
        agents: agents
          ? [
              { id: "one", name: "Guide" },
              { id: "two", name: "Trainer" },
            ]
          : [],
      });
    if (path === "/api/mobile/playground") {
      runs++;
      if (runs === 1) return reply({ answer: "Completed trial" });
      if (runs === 2) {
        await delayed.promise;
        return route.abort().catch(() => {});
      }
      return route.abort();
    }
    const id = path.split("/").pop();
    if (req.method() === "GET")
      return failB && id === "B"
        ? route.abort()
        : reply({ messages: messages[id] });
    posts++;
    if (commit)
      messages[id].push(
        { role: "user", text: req.postDataJSON().question },
        { role: "assistant", text: "Committed" },
      );
    return route.abort();
  });
  await p.goto(url + "/mobile");
  const code = p.getByLabel("Pairing code");
  await code.fill("synthetic");
  assert.equal(await code.getAttribute("type"), "password");
  await b("Pair device").click();
  await b("Pairing…").waitFor();
  assert.ok(await b("Pairing…").isDisabled());
  gate.resolve();
  await p.getByText(/Code not accepted/).waitFor();
  await code.fill("synthetic");
  await b("Pair device").click();
  await p.getByText("A only", { exact: true }).waitFor();
  assert.equal(attempts, 2);
  console.log("PASS masked pairing, pending lock and rejection");
  const message = p.getByLabel("Message", { exact: true });
  const pick = async (name) => {
    await p.locator(".picker").click();
    const dialog = p.getByRole("dialog");
    await dialog.getByText(name, { exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
  };
  for (const width of [360, 390, 430]) {
    await p.setViewportSize({ width, height: 800 });
    for (const scale of [100, 200]) {
      await p.evaluate(
        (scale) => (document.documentElement.style.fontSize = scale + "%"),
        scale,
      );
      await p.waitForTimeout(120);
      assert.ok(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      assert.ok(
        await b("Send").evaluate(
          (el) => el.offsetWidth >= 48 && el.offsetHeight >= 48,
        ),
      );
      assert.equal(await p.locator(".lane [role=region]").count(), 2);
      assert.ok(
        await p
          .locator(".lane [role=region]")
          .evaluateAll((els) =>
            els.every(
              (e) => e.clientWidth <= innerWidth - 32 && e.tabIndex === 0,
            ),
          ),
      );
      await p.locator(".picker").click();
      await p.getByRole("dialog").waitFor();
      assert.ok(
        await p
          .locator(".rows button")
          .evaluateAll(
            (els) =>
              els.length === 2 &&
              els.every(
                (e) =>
                  e.offsetHeight >= 52 && e.scrollWidth <= e.clientWidth + 1,
              ),
          ),
      );
      await p.keyboard.press("Escape");
      await p.getByRole("dialog").waitFor({ state: "hidden" });
      assert.ok(
        await p
          .locator(".picker")
          .evaluate((el) => document.activeElement === el),
      );
    }
  }
  await p.evaluate(() => (document.documentElement.style.fontSize = ""));
  console.log(
    "PASS 360/390/430 at 100% and 200%, wide Markdown, long titles, keyboard focus",
  );
  await message.fill("A draft");
  failB = true;
  await pick("B");
  await b("Retry loading").waitFor();
  assert.ok(await b("Send").isDisabled());
  assert.equal(await message.inputValue(), "");
  assert.equal(await p.getByText("A only").count(), 0);
  failB = false;
  await b("Retry loading").click();
  await p.getByText("B only").waitFor();
  await message.fill("B draft");
  await pick(long);
  assert.equal(await message.inputValue(), "A draft");
  await pick("B");
  assert.equal(await message.inputValue(), "B draft");
  assert.equal(posts, 0);
  console.log(
    "PASS failed B history, disabled send, GET-only retry and isolated A/B drafts",
  );
  for (const after of [false, true]) {
    commit = after;
    await b("Send").click();
    await b("Check conversation").waitFor();
    assert.ok(await b("Send").isDisabled());
    await b("Check conversation").click();
    await p
      .getByText(after ? /Message confirmed/ : /No matching message/)
      .waitFor();
    assert.equal(await message.inputValue(), after ? "" : "B draft");
    assert.equal(posts, after ? 2 : 1);
  }
  await p.getByText("Committed", { exact: true }).waitFor();
  console.log("PASS lost delivery before and after commit, no replay");
  await b("Playground").click();
  await pick("Trainer");
  const prompt = p.getByLabel("Experiment question");
  assert.ok(await b("Run experiment").isDisabled());
  await prompt.fill("Try");
  await b("Run experiment").click();
  await p.getByText("Run complete").waitFor();
  await prompt.fill("Cancel");
  await b("Run experiment").click();
  await b("Stop").click();
  delayed.resolve();
  await p.getByText("Stopped", { exact: true }).waitFor();
  assert.equal(await prompt.inputValue(), "Cancel");
  await b("Run experiment").click();
  await p.getByText("Run interrupted").waitFor();
  assert.equal(runs, 3);
  await pick("Guide");
  assert.equal(await p.getByText("Completed trial").count(), 0);
  await b("Chat").click();
  await message.fill("Private draft");
  pairedRole = null;
  await b("Send").click();
  await p.getByText("Pair this device again").waitFor();
  assert.equal(await p.locator("textarea,nav,.lane").count(), 0);
  await b("Enter a new code").click();
  agents = false;
  await code.fill("synthetic");
  await b("Pair device").click();
  await p.getByText("A only", { exact: true }).waitFor();
  await pick("B");
  assert.equal(await message.inputValue(), "");
  await b("Playground").click();
  await p.getByText(/No agents approved/).waitFor();
  assert.ok(await b("Run experiment").isDisabled());
  await p.close();
  console.log(
    "PASS agent selection, trial, Stop, interruption, session loss, cleared drafts, empty agents",
  );
}
