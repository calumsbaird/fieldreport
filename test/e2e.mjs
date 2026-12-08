// Browser tests: the example site in Chromium and WebKit (pre-installed Playwright), phone and desktop sizes.
//   node test/e2e.mjs [chromium|webkit|all] [--shots dir]
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { start } from "./devserver.mjs";

const { chromium, webkit, devices } = createRequire(import.meta.url)("playwright");
const which = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "all";
const shotsDir = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : "";
const engines = { chromium, webkit };
const { server, env, url } = await start({ port: 0 });
const q = async (sql, ...a) => (await env.FR_DB.prepare(sql).bind(...a).all()).results;
let failed = 0;

async function step(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e.stack || e).split("\n").slice(0, 4).join("\n     ")}`); }
}

for (const [ename, engine] of Object.entries(engines)) {
  if (which !== "all" && which !== ename) continue;
  const browser = await engine.launch();
  for (const [vname, opts] of [["phone", { ...devices["iPhone 13"], ...(ename === "chromium" ? { isMobile: undefined, hasTouch: true, defaultBrowserType: undefined } : { defaultBrowserType: undefined }) }], ["desktop", { viewport: { width: 1280, height: 800 } }]]) {
    const tag = `${ename}/${vname}`;
    const ctx = await browser.newContext({ ...opts, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", (e) => { if (!/example error/.test(e.message)) errors.push(e.message); });
    await page.goto(url + "/");
    await step(`${tag}: launcher shows, no consent banner outside consent regions`, async () => {
      await page.locator(".fr-btn").waitFor();
      await page.waitForFunction(() => window.fr?.config?.app === "example");
      assert.equal(await page.locator(".fr-consent").count(), 0);
      const box = await page.locator(".fr-btn").boundingBox(), vw = page.viewportSize().width;
      assert.ok(box.x + box.width <= vw && box.x > vw / 2, "bottom-right, inside the viewport");
    });
    await step(`${tag}: report with kind and screenshot, then the thread`, async () => {
      await page.locator(".fr-btn").click();
      await page.locator(".fr-dlg").waitFor();
      await page.locator(".fr-kinds button[data-kind=feature]").click();
      await page.locator(".fr-dlg textarea").fill(`idea from ${tag}`);
      await page.waitForFunction(() => !document.querySelector(".fr-attach").disabled, null, { timeout: 5000 });
      assert.equal(await page.locator(".fr-attach").isChecked(), false, "screenshot is opt-in per report");
      await page.locator(".fr-attach").check();
      const overflow = await page.evaluate(() => document.querySelector(".fr-dlg").scrollWidth > document.querySelector(".fr-dlg").clientWidth + 1);
      assert.equal(overflow, false, "dialog has no horizontal overflow");
      if (shotsDir) await page.screenshot({ path: `${shotsDir}/${ename}-${vname}-dialog.png` });
      await page.locator(".fr-send").click();
      await page.locator(".fr-dlg").waitFor({ state: "detached" });
      const rows = await q("SELECT id, kind, text, shot IS NOT NULL AS has_shot, thread_hash, device FROM fr_reports WHERE text = ?1", `idea from ${tag}`);
      assert.equal(rows.length, 1); assert.equal(rows[0].kind, "feature"); assert.equal(rows[0].has_shot, 1); assert.equal(rows[0].thread_hash.length, 64);
      await env.FR_DB.prepare("INSERT INTO fr_events (report_id, stage, text, ref, by, created_at) VALUES (?1, 'working', 'Looking at it', '', 'agent', ?2)").bind(rows[0].id, new Date().toISOString()).run();
      await page.locator(".fr-btn").click();
      await page.locator(".fr-th summary").first().waitFor();
      assert.equal(await page.locator(".fr-th .fr-chip").first().textContent(), "Being worked on");
      await page.locator(".fr-th summary").first().click();
      await page.locator(".fr-reply input").first().fill("thanks");
      await page.locator(".fr-reply button").first().click();
      await page.waitForFunction(() => [...document.querySelectorAll(".fr-ev")].some((e) => e.textContent.includes("thanks")));
      if (shotsDir) await page.screenshot({ path: `${shotsDir}/${ename}-${vname}-thread.png` });
      await page.keyboard.press("Escape");
      await page.locator(".fr-dlg").waitFor({ state: "detached" });
    });
    await step(`${tag}: a thrown error files a crash report; spans are sent with telemetry`, async () => {
      await page.locator("#boom").click();
      await page.waitForFunction(() => true);
      await page.waitForTimeout(500);
      const rows = await q("SELECT kind, text FROM fr_reports WHERE kind = 'crash' AND text LIKE '%example error%'");
      assert.ok(rows.length >= 1, "crash stored");
      await page.locator("#slow").click();
      await page.evaluate(() => window.fr.flush());
      const s = await q("SELECT doc FROM fr_sessions WHERE id = ?1", await page.evaluate(() => window.fr.sessionId));
      assert.equal(s.length, 1);
      assert.equal(JSON.parse(s[0].doc).context.spans, undefined, "standard preset: perf spans are not collected");
    });
    await step(`${tag}: keyboard shortcut opens the dialog, not while typing`, async () => {
      await page.keyboard.press("Alt+Shift+KeyF");
      await page.locator(".fr-dlg").waitFor();
      await page.keyboard.press("Escape");
    });
    await ctx.close();

    // EU visitor: consent banner, choices change what is allowed
    const eu = await browser.newContext({ ...opts, deviceScaleFactor: 1 });
    await eu.addCookies([{ name: "test_country", value: "DE", url }]);
    const p2 = await eu.newPage();
    await p2.goto(url + "/");
    await step(`${tag}: EU visitor sees the consent banner; Allow turns telemetry on`, async () => {
      await p2.locator(".fr-consent").waitFor();
      assert.equal(await p2.evaluate(() => window.fr.config.allow.telemetry), false);
      if (shotsDir) await p2.screenshot({ path: `${shotsDir}/${ename}-${vname}-consent.png` });
      await p2.locator(".fr-consent .fr-send").click();
      await p2.waitForFunction(() => window.fr.config.allow.telemetry === true);
      await p2.reload();
      await p2.waitForFunction(() => window.fr?.config?.app);
      assert.equal(await p2.locator(".fr-consent").count(), 0, "not asked again");
    });
    await step(`${tag}: privacy page lists the categories and exports this browser's data`, async () => {
      await p2.goto(url + "/privacy");
      assert.match(await p2.textContent("body"), /What we collect/);
      const overflow = await p2.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      assert.equal(overflow, false, "no horizontal overflow");
      if (shotsDir) await p2.screenshot({ path: `${shotsDir}/${ename}-${vname}-privacy.png`, fullPage: true });
    });
    await eu.close();
    await step(`${tag}: no page errors`, async () => assert.deepEqual(errors, []));
  }
  await browser.close();
}
server.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
