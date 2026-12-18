// Run against a built frontend with the same Playwright installation as routing-ui-smoke.cjs.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preview } from "vite";
import { createSessionServer } from "./admin-server.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
const temp = await mkdtemp(join(tmpdir(), "gp-animated-actions-"));
const api = createSessionServer(join(temp, "test.sqlite"), {
  credentialStore: {
    status: async () => false,
    read: async () => {
      throw Error("No test provider");
    },
  },
});
let browser, ui;
try {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  ui = await preview({
    configFile: false,
    build: { outDir: "dist/web" },
    logLevel: "silent",
    preview: {
      host: "127.0.0.1",
      port: 0,
      proxy: { "/api": { target: "http://127.0.0.1:" + api.address().port } },
    },
  });
  const origin = "http://127.0.0.1:" + ui.httpServer.address().port;
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({
    viewport: { width: 1360, height: 880 },
    reducedMotion: "no-preference",
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  await page.addInitScript(() => {
    window.audioCounts = [0, 0];
    window.AudioContext = class extends AudioContext {
      constructor(...args) {
        super(...args);
        window.audioCounts[0]++;
      }
      close() {
        window.audioCounts[1]++;
        return super.close();
      }
    };
  });
  let fail = "",
    creates = 0,
    deletes = 0;
  await page.route("**/*", (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith("/api/week3/sessions")) {
      const method = req.method();
      if (method === "POST" && url.pathname === "/api/week3/sessions") creates++;
      if (method === "DELETE") deletes++;
      if (fail && method === fail) return route.fulfill({ status: 503, json: {} });
    }
    return route.continue();
  });
  const shot = async (name) => {
    if (process.env.ACTION_SHOTS)
      await page.screenshot({ path: join(process.env.ACTION_SHOTS, name + ".png") });
  };
  const sidebar = page.locator('aside[aria-label="Sessions"]:visible');
  const toggle = sidebar.getByLabel("Animated Actions");
  const newChat = sidebar.getByRole("button", { name: "New session" });
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const layer = page.locator("[data-mascot-action]");
  const idle = async () => layer.waitFor({ state: "detached" });
  const row = (name) => sidebar.getByLabel("Actions for " + name, { exact: true });
  async function enter() {
    await page.locator("#tab-lab").click();
    await page.locator("#labs-tab-chat").click();
    await newChat.waitFor();
  }
  async function create(name) {
    await newChat.click();
    await page.getByLabel("Session Name", { exact: false }).fill(name);
    await btn("Create Session").click();
    if (!fail) await row(name).waitFor({ state: "attached" });
  }
  async function remove(name, confirm = true) {
    await row(name).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = page.getByRole("dialog", { name: /Delete session/ });
    await dialog.getByRole("button", { name: confirm ? "Delete" : "Cancel", exact: true }).click();
    if (confirm && !fail) await row(name).waitFor({ state: "detached" });
  }
  let started;
  const at = async (ms) => page.waitForTimeout(Math.max(0, started + ms - Date.now()));
  async function scene(kind) {
    started = Date.now();
    await layer.waitFor({ state: "attached" });
    assert.equal(await layer.getAttribute("data-mascot-action"), kind);
    assert.equal(await layer.evaluate((el) => getComputedStyle(el).pointerEvents), "none");
    assert.equal(await layer.getAttribute("aria-hidden"), "true");
    assert.deepEqual(await layer.locator("canvas").boundingBox(), { x: 0, y: 0, ...page.viewportSize() });
  }
  await page.goto(origin);
  await enter();
  assert.equal(await toggle.isChecked(), false);
  await create("Draft");
  assert.equal(await layer.count(), 0);
  await remove("Draft");
  assert.equal(await layer.count(), 0);
  await create("Design notes");
  await create("Launch checklist");
  await toggle.check();
  await page.reload();
  await enter();
  assert.ok(await toggle.isChecked());
  console.log("PASS default off, create/delete and preference persistence");

  fail = "POST";
  await create("Rejected");
  await page
    .getByText(/Could not create session/)
    .first()
    .waitFor();
  assert.equal(await layer.count(), 0);
  assert.equal(await row("Rejected").count(), 0);
  fail = "";
  await btn("Cancel").click();
  await remove("Design notes", false);
  assert.equal(await layer.count(), 0);
  fail = "DELETE";
  await remove("Design notes");
  await page.getByText(/Could not delete this session/).waitFor();
  assert.equal(await layer.count(), 0);
  assert.equal(await row("Design notes").count(), 1);
  fail = "";
  await btn("Cancel").click();
  console.log("PASS canceled delete and failed requests");

  await create("Pixel workshop");
  await scene("CHAT_CREATED");
  // Read only the transparent mascot canvas, never the application content.
  async function travel(ms, name) {
    await at(ms);
    const { home, prints } = await layer.locator("canvas").evaluate((canvas) => {
      const { width, height } = canvas;
      const data = canvas.getContext("2d").getImageData(0, 0, width, height).data;
      let home = null,
        prints = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (!data[i + 3]) continue;
        // The moss on the burrow and fading paw prints have distinct colors.
        if (!home && data[i] === 187 && data[i + 1] === 235 && data[i + 2] === 85)
          home = { x: (i / 4) % width, y: Math.floor(i / 4 / width) };
        if (
          Math.abs(data[i] - 52) < 3 &&
          Math.abs(data[i + 1] - 41) < 3 &&
          Math.abs(data[i + 2] - 91) < 3 &&
          data[i + 3] < 224
        )
          prints++;
      }
      return { home, prints };
    });
    assert.ok(home, "visible burrow");
    assert.ok(prints > 60, "multiple fading footprints on " + name);
    await shot(name);
    return home;
  }
  const home = await travel(1320, "artist-walk");
  const target = await row("Pixel workshop").boundingBox();
  assert.ok(home.x - target.x > 500);
  await at(2490);
  await shot("artist");
  const reveal = () =>
    row("Pixel workshop").evaluate((el) => el.closest("li").getAnimations()[0].currentTime);
  assert.ok((await reveal()) > 0 && (await reveal()) < 1000);
  await at(3470);
  await shot("signature");
  assert.deepEqual(await travel(4520, "artist-return"), home);
  assert.equal(await reveal(), 1000);
  await idle();
  await row("Pixel workshop").waitFor();
  await remove("Design notes");
  await scene("CHAT_DELETED");
  assert.equal(await layer.locator("[id]").count(), 0);
  const demolitionHome = await travel(1350, "hammer-walk");
  await at(2190);
  await shot("hammer");
  assert.equal(await layer.locator("li").count(), 1);
  await at(2720);
  await shot("bonk");
  assert.equal(await layer.locator("li").count(), 0);
  assert.deepEqual(await travel(4540, "hammer-return"), demolitionHome);
  await at(5350);
  await shot("home");
  await idle();
  await shot("restored");
  assert.equal(await row("Design notes").count(), 0);
  assert.equal(await row("Pixel workshop").count(), 1);
  console.log("PASS successful paint and demolition");

  const count = creates;
  await create("One");
  await scene("CHAT_CREATED");
  await create("Two");
  await scene("CHAT_CREATED");
  assert.equal(creates, count + 2);
  assert.equal(await layer.count(), 1);
  await toggle.uncheck();
  await idle();
  await toggle.check();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await remove("One");
  await create("Still");
  assert.equal(await layer.count(), 0);
  console.log("PASS rapid actions, cancellation and reduced motion");

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    window.fallbackCount = 0;
    Element.prototype.animate = function (frames, options) {
      if (this.matches("li") && frames[0]?.clipPath) {
        window.fallbackCount++;
        Element.prototype.animate = animate;
        throw Error("Deliberate animation failure");
      }
      return animate.call(this, frames, options);
    };
  });
  await create("Fallback");
  assert.equal(await page.evaluate(() => window.fallbackCount), 1);
  await idle();
  await row("Fallback").waitFor();
  assert.equal(await row("Fallback").evaluate((el) => el.closest("li").getAnimations().length), 0);
  console.log("PASS presentation failure leaves the created session intact");
  await page.locator(".finale-launch").click();
  await btn("Mute").click();
  await page.keyboard.press("Escape");
  const audio = () => page.evaluate(() => window.audioCounts);
  const before = await audio();
  await create("Quiet");
  await scene("CHAT_CREATED");
  assert.deepEqual(await audio(), before);
  await page.setViewportSize({ width: 412, height: 860 });
  await idle();
  await btn("Sessions").click();
  assert.ok(await toggle.isChecked());
  await create("Pocket studio");
  await scene("CHAT_CREATED");
  const mobileHome = await travel(1380, "mobile-walk");
  await at(2480);
  await shot("narrow");
  await at(3480);
  await shot("mobile-signature");
  assert.deepEqual(await travel(4700, "mobile-return"), mobileHome);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await idle();
  await remove("Pocket studio");
  await scene("CHAT_DELETED");
  const smallHome = await travel(1350, "mobile-hammer");
  assert.equal(await layer.locator("li").count(), 1);
  await at(2720);
  await shot("mobile-bonk");
  assert.equal(await layer.locator("li").count(), 0);
  assert.deepEqual(await travel(4640, "mobile-hammer-return"), smallHome);
  await idle();
  assert.deepEqual(await audio(), before);
  assert.equal(before[0], before[1]);
  assert.deepEqual(errors, []);
  console.log("PASS shared mute, resource cleanup and mobile layout", { creates, deletes, audio: before });
} finally {
  await browser?.close();
  await ui?.close();
  api.close();
  await rm(temp, { recursive: true, force: true });
}
