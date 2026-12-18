// After building the web app, run node scripts/routing-ui-smoke.cjs --finale.
import assert from "node:assert/strict";

async function holdRequest(page) {
  // Hold one ordinary read in flight across the transition without calling any model.
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const probe = "**/api/version?finale-test";
  await page.route(probe, async (route) => {
    await pending;
    await route.fulfill({ json: { complete: true } });
  });
  const started = page.waitForRequest(probe);
  const response = page.evaluate(async () => (await fetch("/api/version?finale-test")).json());
  await started;
  return async () => {
    release();
    assert.deepEqual(await response, { complete: true });
    await page.unroute(probe);
  };
}

export async function verifyFinale(page, capture = async () => {}) {
  const launch = page.getByRole("button", { name: /play the day 35 grand finale/i });
  const dialog = page.getByRole("dialog", { name: "Day 35 grand finale" });
  const canvas = dialog.getByRole("img", { name: /WE DID IT!/ });
  const control = (name) => dialog.getByRole("button", { name, exact: true });
  const sidebar = page.locator("nav[aria-label='Application modules']");
  const alpha = () => canvas.evaluate((node) => node.getContext("2d").getImageData(0, 0, 1, 1).data[3]);
  const flying = (selector) =>
    page.locator(selector).evaluateAll((elements) =>
      elements.flatMap((el) =>
        el
          .getAnimations()
          .filter((a) => a.effect?.getKeyframes().some((k) => k.translate && k.rotate))
          .map((a) => a.currentTime),
      ),
    );
  const clear = async () => {
    await dialog.waitFor({ state: "detached" });
    assert.ok(await launch.evaluate((el) => document.activeElement === el));
    assert.ok(await sidebar.evaluate((el) => getComputedStyle(el).opacity === "1"));
    assert.equal(
      await page.evaluate(
        () =>
          document
            .getAnimations()
            .filter((a) => a.effect?.getKeyframes().some((k) => k.translate && k.rotate)).length,
      ),
      0,
    );
  };

  await page.setViewportSize({ width: 1280, height: 720 });
  await launch.waitFor();
  assert.ok(
    await page
      .locator("#tab-reports")
      .evaluate(
        (el) =>
          el.getBoundingClientRect().bottom <=
          document.querySelector(".finale-launch").getBoundingClientRect().top,
      ),
  );
  await page.locator("#tab-lab").click();
  await page.getByRole("heading", { name: "Labs", exact: true }).waitFor();
  const current = await page.locator("#panel-lab").elementHandle();
  await capture("labs");
  const finishRequest = await holdRequest(page);
  await launch.focus();
  await page.keyboard.press("Enter");
  await canvas.waitFor();
  await finishRequest();
  await control("Mute").click();
  await control("Unmute").click();
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .some((a) => a.effect?.getKeyframes().some((k) => k.translate && k.rotate && k.rotate !== "0deg")),
  );
  await control("Replay").click();
  assert.equal(await dialog.count(), 1);
  assert.ok((await alpha()) < 255);
  await page.keyboard.press("Escape");
  await clear();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await launch.click();
  const start = Date.now();
  for (const [ms, name] of [
    [880, "kick"],
    [3970, "spring"],
    [6220, "bonk"],
    [6870, "dizzy"],
    [8390, "push"],
    [8980, "clash"],
    [10630, "chase"],
    [11970, "tiptoe"],
    [12600, "leap"],
    [13410, "crash"],
    [13970, "chaos"],
    [15410, "wreckage"],
    [18270, "friends"],
    [19080, "high-five"],
    [22250, "victory"],
    [25100, "finish"],
  ]) {
    await page.waitForTimeout(Math.max(0, start + ms - Date.now()));
    if (name === "bonk") {
      assert.ok((await flying("main button")).length > 0);
      assert.equal((await flying("main .MuiPaper-root")).length, 0);
    }
    if (name === "clash") {
      const cards = (await flying("main .MuiPaper-root")).sort((a, b) => b - a);
      assert.equal(cards.length, 2);
      assert.ok(
        Math.abs(cards[0] - cards[1] - 580) < 2,
        "second panel follows the shove by exactly the travel time",
      );
    }
    if (name === "leap") assert.equal((await flying("nav")).length, 0);
    if (name === "wreckage") assert.equal((await flying("nav")).length, 1);
    if (name === "friends") assert.equal((await flying("nav")).length, 0);
    if (name === "wreckage")
      assert.ok((await alpha()) < 255, "the wreckage is still visible before gathering");
    if (name === "friends") assert.equal(await alpha(), 255);
    await capture(name);
  }
  assert.equal(await alpha(), 255);
  await control("Back to App").click();
  await clear();
  assert.ok(await current.evaluate((el) => el.isConnected && !el.hidden));
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await page.locator("#tab-reports").click();
  await page.getByText("Day 34", { exact: true }).click();
  const report = page
    .frameLocator("iframe")
    .getByRole("heading", { name: "Reliability & Cost Controls", exact: true });
  await report.waitFor();

  // A report has different targets. Relayout mid-flight, then switch motion off without leaving the page.
  await launch.click();
  await page.waitForFunction(
    () =>
      document.querySelectorAll("nav [role=tab]").length &&
      [...document.querySelectorAll("nav [role=tab]")].some((el) =>
        el.getAnimations().some((a) => a.effect.getKeyframes().some((k) => k.rotate)),
      ),
  );
  await page.setViewportSize({ width: 980, height: 700 });
  await page.waitForFunction(() => document.querySelector("dialog canvas").clientWidth === 980);
  await capture("reports-kick");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await control("Unmute").waitFor();
  assert.equal((await flying("nav [role=tab]")).length, 0);
  await page.keyboard.press("Escape");
  await clear();
  await report.waitFor();

  await launch.click();
  await canvas.waitFor();
  assert.equal(await alpha(), 255);
  assert.ok(await control("Unmute").isDisabled());
  const pixelSample = () => canvas.evaluate((el) => el.toDataURL().slice(-5000));
  const still = await pixelSample();
  await page.waitForTimeout(220);
  assert.equal(await pixelSample(), still);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.querySelector("dialog canvas").clientWidth === 390);
  await capture("portrait");
  assert.equal(await alpha(), 255);
  await page.keyboard.press("Escape");
  await clear();
  await report.waitFor();
  await page.getByRole("button", { name: "Back to Reports" }).click();
  assert.ok(await page.getByText("Day 34", { exact: true }).isVisible());
  await verifyPlay(page, capture);
}
// Drive normal keyboard events with a controllable frame clock to check contact and misses.
export async function verifyPlay(page, capture = async () => {}) {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.locator("#tab-lab").click();
  const launch = page.locator(".finale-launch");
  const game = page.locator("dialog.grand-finale");
  const score = game.getByRole("status");
  const progress = async () => (await score.innerText()).match(/\d+/g).map(Number);
  const play = page.getByRole("button", { name: "PLAY", exact: true });
  const tabs = page.locator("nav [role=tab]");
  const original = await tabs.evaluateAll((els) => els.map((el) => getComputedStyle(el).opacity));
  await launch.hover();
  await play.waitFor();
  await capture("arcade-menu");
  await page.getByRole("button", { name: "GO!", exact: true }).click();
  await game.getByRole("img", { name: /WE DID IT!/ }).waitFor();
  await page.keyboard.press("Escape");
  await launch.hover();
  const finishRequest = await holdRequest(page);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 500));
  await play.click();
  await game.getByRole("img", { name: /Fox destruction mode/ }).waitFor();
  await page.clock.runFor(48);
  await score.waitFor();
  const [hits, total] = await progress();
  assert.equal(hits, 0);
  assert.ok(total > 10);
  await capture("arcade-start");
  await game.getByRole("button", { name: "Mute", exact: true }).click();
  await game.getByRole("button", { name: "Unmute", exact: true }).click();

  const tick = (ms) => page.clock.runFor(ms);
  async function walk(key, ms) {
    await page.keyboard.down(key);
    await tick(ms);
    await page.keyboard.up(key);
  }
  // Walk into empty space below Labs, take a swing, and check that nothing vanished.
  await walk("ArrowDown", 500);
  await walk("d", 1616);
  await capture("arcade-trail");
  await page.keyboard.press("Space");
  await tick(420);
  assert.deepEqual(await progress(), [0, total, 0]);
  await walk("a", 1856);
  await walk("w", 1440);
  await page.keyboard.down("Space");
  await tick(96);
  assert.equal((await progress())[0], 0);
  await capture("arcade-hammer");
  await tick(165);
  await capture("arcade-bonk");
  await finishRequest();
  await page.keyboard.down("Space");
  await tick(430);
  await page.keyboard.up("Space");
  assert.equal((await progress())[0], 1);
  assert.equal(await tabs.first().evaluate((el) => getComputedStyle(el).opacity), "0");
  await page.keyboard.press("Escape");
  await game.waitFor({ state: "detached" });
  assert.deepEqual(await tabs.evaluateAll((els) => els.map((el) => getComputedStyle(el).opacity)), original);
  assert.ok(await launch.evaluate((el) => el === document.activeElement));
  await launch.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.ok(await play.evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Enter");
  await tick(64);
  assert.equal((await progress())[0], 0);
  await walk("ArrowUp", 1440);
  await walk("ArrowLeft", 200);
  // Clear all visible Lab objects, including nested controls. Each hit must make progress.
  const speed = 1280 * 0.38;
  let x = (12 * 720) / 209,
    y = x;
  for (let i = 0; i < total; i++) {
    const [n, count] = await progress();
    if (n === count) break;
    const point = await page.evaluate(() => {
      for (const el of document.querySelectorAll(
        "nav [role=tab],header,main .MuiPaper-root,main button,main h2,main .MuiInputBase-root",
      )) {
        const r = el.getBoundingClientRect();
        if (
          !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
          r.bottom <= 0 ||
          r.top >= innerHeight ||
          r.width < 10
        )
          continue;
        return { x: r.left + r.width / 2, y: (Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2 };
      }
    });
    assert.ok(point, "a remaining visible object is reachable");
    const dx = Math.round((((point.x - x) / speed) * 1000) / 16) * 16;
    const dy = Math.round((((point.y - y) / speed) * 1000) / 16) * 16;
    if (dx) await walk(dx > 0 ? "ArrowRight" : "ArrowLeft", Math.abs(dx));
    if (dy) await walk(dy > 0 ? "s" : "w", Math.abs(dy));
    x = Math.max((12 * 720) / 209, x + (dx * speed) / 1000);
    y = Math.max((12 * 720) / 209, y + (dy * speed) / 1000);
    await page.keyboard.press("Space");
    if (point.x > 150 && point.y > 125) {
      await tick(112);
      await capture("arcade-swing");
      await tick(304);
    } else await tick(416);
    const [next] = await progress();
    assert.ok(next > n, "hammer should reach the selected visible target at " + JSON.stringify(point));
    if (next > n + 1 && next < count) await capture("arcade-shatter");
  }
  assert.deepEqual(await progress(), [total, total, 100]);
  await capture("arcade-clear");
  await tick(5700);
  await game.getByRole("img", { name: /WE DID IT!/ }).waitFor();
  await capture("arcade-win");
  await game.getByRole("button", { name: "Replay", exact: true }).click();
  await tick(64);
  assert.deepEqual(await progress(), [0, total, 0]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 900, height: 640 });
  await tick(64);
  await walk("ArrowUp", 1400);
  await page.keyboard.press("Space");
  await tick(384);
  assert.ok((await progress())[0] > 0, "reduced motion still supports gameplay");
  assert.ok(await game.getByRole("button", { name: "Unmute", exact: true }).isDisabled());
  await game.getByRole("button", { name: "Back to App" }).click();
  await game.waitFor({ state: "detached" });
  await page.clock.resume();
  assert.deepEqual(await tabs.evaluateAll((els) => els.map((el) => getComputedStyle(el).opacity)), original);
  assert.equal(await page.locator("#tab-lab").getAttribute("aria-selected"), "true");
  assert.equal(
    await page.evaluate(
      () =>
        document.getAnimations().filter((a) => a.effect.getKeyframes().every((k) => k.opacity === "0"))
          .length,
    ),
    0,
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
}
