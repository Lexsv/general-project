// Run against the production preview with an existing Playwright installation.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { resolve, join } = require("node:path");
const { mkdtemp, rm } = require("node:fs/promises");
const { DatabaseSync } = require("node:sqlite");
const assert = require("node:assert/strict");
(async () => {
  const root = resolve(__dirname, "..");
  const mobile = process.argv.includes("--mobile");
  const { preview } = await import("vite");
  const { browserSession } = await import("../tests/admin-server.mjs");
  const { workspace, run } = await import(
    root + "/backend/fixtures/experiment.mjs"
  );
  const db = new DatabaseSync(":memory:");
  const keep = process.argv.includes("--keep-screenshots") && !process.env.CI;
  let ui, browser, screenshots;
  try {
    screenshots = await mkdtemp(join(require("node:os").tmpdir(), "gp-routing-"));
    const { sessions, name, value } = browserSession(db);
    ui = await preview({
      configFile: false, build: { outDir: "dist/web" },
      preview: { host: "127.0.0.1", port: 0 },
    });
    const origin = "http://127.0.0.1:" + ui.httpServer.address().port;
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage({
      hasTouch: mobile,
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    });
    page.setDefaultTimeout(7000);
    await page.context().addCookies([{ name, value, url: origin, httpOnly: true }]);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const base = {
      provider: "openai",
      model: "gpt-5.6-luna",
      maxTokens: 128,
      parameters: [],
    };
    const fallback = { ...base, model: "gpt-5.6-terra" };
    const hybrid = {
      mode: "hybrid",
      primary: base,
      fallback,
      maxGenerationTokens: 128,
      maxCostUsd: 0.05,
      maxAttempts: 2,
      timeoutMs: 30000,
    };
    const definitions = {
      hybrid,
      budget: {
        mode: "budget",
        candidates: [base, fallback],
        maxGenerationTokens: 128,
        maxAttempts: 2,
        timeoutMs: 30000,
        maxCostUsd: 0.01,
      },
    };
    const localModel = (
      await import(root + "/shared/ollama-protocol.ts")
    ).ollamaModel("fixture:math", {
      capabilities: ["completion"],
      model_info: {
        "general.architecture": "fixture",
        "fixture.context_length": 8192,
      },
    });
    const savedRuns = [];
    const modelRequests = [];
    const w = workspace();
    w.tasks[0] = {
      ...w.tasks[0],
      question: "Synthetic test fixture · Multiply seven by six.",
      reference: "42",
      answerFormat: "integer",
    };
    w.experts[0].name = "Arithmetic instructions";
    const r = run();
    r.snapshot.question = w.tasks[0].question;
    r.snapshot.reference = "42";
    r.snapshot.routing = {
      groupId: "fixture-group",
      config: structuredClone(hybrid),
      format: "integer",
    };
    r.evaluations = [];
    r.snapshot.evaluationRequested = false;
    r.evaluationStatus = "not_evaluated";
    r.results[0].attempts = [base, fallback].map((c, i) => ({
      id: "test-" + i,
      status: "succeeded",
      actualModel: c.model,
      text: i ? "42" : "43",
      ms: 1200 + i * 200,
      usage: { input: 70, output: 2 },
      cost: { source: "catalog", estimated: true, usd: 0.0002 },
      route: {
        provider: c.provider,
        model: c.model,
        effective: c,
        quote: { input: 100, output: 128, usd: 0.001 },
        allowance: { input: 70, output: 2, usd: 0.0002 },
        check: {
          correctness: i ? "correct" : "incorrect",
          completeness: "complete",
          format: "valid",
        },
        reason: i ? "accepted" : "incorrect",
      },
    }));
    r.started = 1000;
    r.ended = 3600;
    r.routingResult = {
      decisions: [
        { ...base, action: "dispatch", reason: "hybrid" },
        { ...base, action: "continue", reason: "incorrect" },
        { ...fallback, action: "dispatch", reason: "hybrid" },
        { ...fallback, action: "stop", reason: "accepted" },
      ],
      reason: "accepted",
      batchConsumed: {
        usd: 0.0004,
        tokens: 144,
        observedUsd: 0.0004,
        partialReceipts: false,
        exposureUsd: 0,
      },
    };
    const skipped = structuredClone(r);
    skipped.id = "fixture-budget";
    skipped.started = 900;
    skipped.ended = 2000;
    skipped.snapshot.question =
      "Synthetic test fixture · Timeout after a pricing skip";
    skipped.snapshot.routing = {
      groupId: "budget-fixture",
      format: "integer",
      config: structuredClone(definitions.budget),
    };
    skipped.results[0].attempts = [
      {
        id: "timed-out",
        actualModel: fallback.model,
        status: "timed-out",
        text: "",
        ms: 1000,
        route: {
          provider: fallback.provider,
          model: fallback.model,
          effective: fallback,
          quote: { input: 100, output: 128, usd: 0.001 },
          allowance: { input: 100, output: 128, usd: 0.001 },
          reason: "timeout",
        },
      },
    ];
    skipped.routingResult = {
      reason: "no-eligible-candidate",
      decisions: [
        {
          provider: base.provider,
          model: base.model,
          action: "skip",
          reason: "unknown-price",
        },
        {
          provider: fallback.provider,
          model: fallback.model,
          action: "dispatch",
          reason: "budget",
        },
        {
          provider: fallback.provider,
          model: fallback.model,
          action: "continue",
          reason: "timeout",
        },
      ],
      batchConsumed: {
        tokens: 228,
        usd: 0.001,
        observedUsd: 0,
        partialReceipts: true,
        exposureUsd: 0.001,
      },
    };
    const record = {
      id: "fixture",
      name: "Test fixture",
      workspace: w,
      runs: [
        { revision: 1, run: r },
        { revision: 1, run: skipped },
      ],
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    };
    const dispatches = [];
    let saves = 0;
    await page.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url()),
        p = url.pathname;
      if (url.origin !== origin) {
        return route.abort();
      }
      if (!p.startsWith("/api/")) return route.continue();
      const client = sessions.current({ headers: await req.allHeaders() });
      if (client?.role !== "ADMIN") return route.fulfill({ status: 401 });
      if (p === "/api/access") return route.fulfill({ json: { role: client.role } });
      let data,
        status = 200;
      if (p === "/api/providers/ollama/config")
        data = { baseUrl: "http://127.0.0.1:11434" };
      else if (p === "/api/providers/ollama/models")
        data = { models: [localModel], baseUrl: "http://127.0.0.1:11434" };
      else if (p === "/api/providers/ollama/request") {
        const body = req.postDataJSON();
        modelRequests.push(body);
        data = {
          model: body.model,
          done: true,
          done_reason: "stop",
          message: { role: "assistant", content: "42" },
          prompt_eval_count: 12,
          eval_count: 2,
        };
      } else if (
        p.startsWith("/api/experiments/fixture/runs/") &&
        req.method() === "PUT"
      ) {
        const body = req.postDataJSON();
        savedRuns.push(body.run);
        data = { revision: body.expectedRevision + 1 };
      } else if (p === "/api/experiments/config/strategies") {
        if (req.method() === "PUT") {
          const { config, previous } = req.postDataJSON();
          assert.deepEqual(previous, definitions[config.mode]);
          definitions[config.mode] = config;
          saves++;
        }
        data = definitions;
      } else if (p === "/api/experiments") data = [record];
      else if (p === "/api/experiments/fixture") {
        if (req.method() === "PUT") {
          record.workspace = req.postDataJSON().workspace;
          record.revision++;
        }
        data = record;
      } else if (p.startsWith("/api/credentials/"))
        data = { saved: false, verification: "unchecked" };
      else if (
        /generate|\/responses|\/completions|\/execute|\/request$/.test(p)
      ) {
        dispatches.push(p);
        status = 403;
        data = {};
      } else {
        status = 404;
        data = {};
      }
      return route.fulfill({ status, json: data });
    });
    await page.goto(origin);
    if (process.argv.includes("--finale")) {
      const { verifyFinale } = await import("../tests/grand-finale-browser.mjs");
      await verifyFinale(page, keep ? name => page.screenshot({ path: join(screenshots, name + ".png") }) : undefined);
      assert.deepEqual(errors, []);
      assert.equal(modelRequests.length, 0);
      assert.deepEqual(dispatches, []);
      console.log("PASS: Day 35 finale, restoration, reduced motion and no inference.");
      return;
    }
    const shot = async (name) => {
      await page.screenshot({
        path: join(screenshots, name + ".png"),
        animations: "disabled",
      });
    };
    const tab = (name) => page.getByRole("tab", { name, exact: true });
    await tab("Providers").click();
    await shot("providers-settings");
    await tab("Strategies").click();
    await shot("strategies");
    await page.getByRole("button", { name: "Configure Hybrid" }).click();
    const scope = page.getByRole("group", { name: "Primary model" });
    await scope.getByRole("combobox", { name: "Provider" }).click();
    await page.getByRole("option", { name: "Ollama" }).click();
    assert.equal(
      await page.getByRole("button", { name: "Save strategy" }).isDisabled(),
      true,
    );
    await scope.getByRole("combobox").nth(1).click();
    await page.getByRole("option", { name: "fixture:math" }).click();
    await shot("hybrid");
    const attempts = page.getByRole("spinbutton", { name: /Maximum attempts/ });
    await attempts.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    assert.equal(await attempts.evaluate(el=>el===document.activeElement),true);
    await page.getByRole("tooltip").filter({hasText:"Dispatches per question"}).waitFor();
    await attempts.fill("3");
    await attempts.hover();
    await page.getByRole("tooltip").filter({hasText:"Dispatches per question"}).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.ok(await page.getByRole("dialog").evaluate(el=>el.scrollWidth<=el.clientWidth));
    await shot("attempts-help-before-save");

    await page.getByRole("button", { name: "Save strategy" }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await shot("saved-hybrid");
    const configureBudget=page.getByRole("button", {name:"Configure Budget"});
    if(mobile) await configureBudget.tap();
    else await configureBudget.click();
    const cost = page.getByRole("spinbutton", {
      name: /Maximum experiment cost/,
    });
    await cost.fill("");
    assert.equal(
      await page.getByRole("button", { name: "Save strategy" }).isDisabled(),
      true,
    );
    await cost.fill("0.01");
    await shot("budget");
    await page.getByRole("button", { name: "Move down" }).first().click();
    await page.getByRole("button", { name: "Save strategy" }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.reload();
    await tab("Providers").click();
    await tab("Strategies").click();
    assert.match(
      await page.getByRole("table", { name: "Routing strategies" }).innerText(),
      /3 attempts/,
    );
    await page.getByRole("button",{name:"Configure Hybrid"}).click();
    assert.equal(await page.getByRole("spinbutton",{name:/Maximum attempts/}).inputValue(),"3");
    await page.keyboard.press("Escape");
    await tab("Labs").click();
    const selector = page.getByRole("combobox", { name: "Execution mode" });
    assert.equal(await selector.innerText(), "Manual");
    for (const mode of ["Budget", "Hybrid"]) {
      await selector.click();
      await page.getByRole("option", { name: mode, exact: true }).click();
      assert.equal(await selector.innerText(), mode);
    }
    await selector.scrollIntoViewIfNeeded();
    await shot("questions-mode");
    await page
      .getByRole("button", { name: "Routing details" })
      .first()
      .scrollIntoViewIfNeeded();
    await shot("routed-results");
    await page.getByRole("button", { name: "Routing details" }).first().click();
    assert.match(await page.getByRole("dialog").innerText(), /Attempt 2/);
    await shot("attempt-details");
    assert.equal(saves, 2);
    assert.deepEqual(dispatches, []);
    assert.equal(modelRequests.length, 0);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Routing details" }).nth(1).click();
    const details = page.getByRole("dialog");
    assert.match(await details.innerText(), /unknown price/);
    assert.match(await details.innerText(), /Observed · Unknown/);
    await shot("budget-exposure");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page
      .getByRole("button", { name: "Run Experiment", exact: true })
      .click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll("h3")].some(
        (x) =>
          x.parentElement.parentElement.innerText.includes("fixture:math") &&
          x.parentElement.parentElement.innerText.includes("accepted"),
      ),
    );
    const completed = savedRuns.findLast(
      (x) => x.routingResult?.reason === "accepted",
    );
    assert.deepEqual(completed.snapshot.routing.config, definitions.hybrid);
    assert.equal(
      completed.results[0].attempts[0].route.check.correctness,
      "correct",
    );
    assert.equal(modelRequests.length, 1);
    assert.equal(modelRequests[0].model, "fixture:math");
    assert.equal(
      modelRequests[0].messages.some((x) => x.content.includes("42")),
      false,
    );
    assert.equal(r.snapshot.routing.config.maxAttempts, 2);
    assert.deepEqual(dispatches, []);
    await page.setViewportSize({ width: 390, height: 844 });
    await tab("Providers").click();
    await tab("Strategies").click();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS: both strategy edits and restoration, Budget reorder, Manual default, mode switches, routed fixture inspection. Eight screenshots. One explicitly launched mocked request, zero live inference.",
    );
  } finally {
    db.close();
    if (screenshots && keep) console.log("Screenshots saved in", screenshots);
    await Promise.all([browser?.close(), ui?.close(),
      screenshots && !keep && rm(screenshots, { recursive: true, force: true })]);
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
