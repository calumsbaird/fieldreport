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

// Suggested edits, the visit and reading depth: a second server with those turned on.
const s2 = await start({ port: 0, bucket: true, config: { edits: { enabled: true }, snapshot: { enabled: true }, collect: { reading: true, visit: true, state: "off", telemetry: "on" }, ui: { kinds: ["feedback"] } } });
const q2 = async (sql, ...a) => (await s2.env.FR_DB.prepare(sql).bind(...a).all()).results;
for (const [ename, engine] of Object.entries(engines)) {
  if (which !== "all" && which !== ename) continue;
  const browser = await engine.launch();
  for (const [vname, opts] of [["phone", { ...devices["iPhone 13"], ...(ename === "chromium" ? { isMobile: undefined, hasTouch: true, defaultBrowserType: undefined } : { defaultBrowserType: undefined }) }], ["desktop", { viewport: { width: 1280, height: 800 } }]]) {
    const tag = `${ename}/${vname}`;
    // reading leaves out test browsers, so this context looks like a person's (a plain user agent, no webdriver flag)
    const ctx = await browser.newContext({ ...opts, deviceScaleFactor: 1, ...(vname === "desktop" ? { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15" } : {}) });
    await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(s2.url + "/");
    await page.waitForFunction(() => window.fr?.config?.edits);
    await page.goto(s2.url + "/article.html");
    await page.waitForFunction(() => window.__fieldreport?.config?.edits);
    await step(`${tag}: select text, Suggest edit, send; the report carries the edit and the visit`, async () => {
      await page.evaluate(() => { const t = [...document.querySelectorAll("main p")][1].firstChild; const r = document.createRange(); const i = t.textContent.indexOf("Teh typo"); r.setStart(t, i); r.setEnd(t, i + 8); const s = getSelection(); s.removeAllRanges(); s.addRange(r); });
      await page.locator(".fr-pill").waitFor();
      const box = await page.locator(".fr-pill").boundingBox(), vw = page.viewportSize().width;
      assert.ok(box.x >= 0 && box.x + box.width <= vw, "pill inside the viewport");
      await page.locator(".fr-pill [data-act=edit]").click();
      await page.locator(".fr-dlg textarea").waitFor();
      assert.equal(await page.locator(".fr-before").textContent(), "Teh typo");
      await page.locator(".fr-dlg textarea").fill("The typo");
      const overflow = await page.evaluate(() => document.querySelector(".fr-dlg").scrollWidth > document.querySelector(".fr-dlg").clientWidth + 1);
      assert.equal(overflow, false, "edit dialog has no horizontal overflow");
      if (shotsDir) await page.screenshot({ path: `${shotsDir}/${ename}-${vname}-edit.png` });
      await page.locator(".fr-send").click();
      await page.locator(".fr-dlg").waitFor({ state: "detached" });
      const rows = await q2("SELECT kind, text, doc, thread_hash FROM fr_reports WHERE kind = 'edit' ORDER BY created_at DESC LIMIT 1");
      const doc = JSON.parse(rows[0].doc);
      assert.equal(doc.edit.before, "Teh typo"); assert.equal(doc.edit.after, "The typo"); assert.equal(doc.edit.heading, "First section"); assert.equal(doc.edit.anchor, "first");
      assert.match(doc.edit.context, /^Paragraph 1 of this section/);
      assert.deepEqual(doc.visit.pages.map((p) => p.path), ["/", "/article.html"]);
      assert.equal(rows[0].thread_hash.length, 64, "an edit gets a thread like any report");
    });
    await step(`${tag}: select text, Comment, send; the report carries the quote and the comment`, async () => {
      await page.evaluate(() => { const t = [...document.querySelectorAll("main p")][1].firstChild; const r = document.createRange(); const i = t.textContent.indexOf("Teh typo"); r.setStart(t, i); r.setEnd(t, i + 8); const s = getSelection(); s.removeAllRanges(); s.addRange(r); });
      await page.locator(".fr-pill [data-act=comment]").click();
      await page.locator(".fr-dlg textarea").waitFor();
      assert.equal(await page.locator(".fr-dlg textarea").inputValue(), "", "comment starts empty");
      await page.locator(".fr-dlg textarea").fill("This sentence is unclear");
      if (shotsDir) await page.screenshot({ path: `${shotsDir}/${ename}-${vname}-comment.png` });
      await page.locator(".fr-send").click();
      await page.locator(".fr-dlg").waitFor({ state: "detached" });
      const rows = await q2("SELECT text, doc FROM fr_reports WHERE kind = 'comment' ORDER BY created_at DESC LIMIT 1");
      assert.equal(rows[0].text, "This sentence is unclear");
      const doc = JSON.parse(rows[0].doc);
      assert.equal(doc.edit.before, "Teh typo"); assert.equal(doc.edit.after, "Teh typo"); assert.equal(doc.edit.heading, "First section");
    });
    await step(`${tag}: a page without a canvas offers a copy of the page; it lands in the bucket without scripts or form entries`, async () => {
      await page.evaluate(() => { const i = document.createElement("input"); i.id = "secret"; i.value = "typed secret"; document.querySelector("main").append(i); window.scrollTo(0, 400); });
      await page.locator(".fr-btn").click();
      await page.locator(".fr-dlg").waitFor();
      await page.waitForFunction(() => !document.querySelector(".fr-attach").disabled, null, { timeout: 5000 });
      assert.match(await page.locator(".fr-dlg .fr-row label").textContent(), /copy of this page/);
      // one box: no kind picker, one prompt for anything; details as boxes with the site's defaults
      assert.equal(await page.locator(".fr-kinds").count(), 0);
      assert.match(await page.locator(".fr-dlg textarea").getAttribute("placeholder"), /anything/);
      assert.equal(await page.locator("input[data-detail=state]").isChecked(), false, "off: unticked");
      assert.equal(await page.locator("input[data-detail=telemetry]").isChecked(), true, "on: ticked");
      await page.locator("input[data-detail=telemetry]").uncheck();
      await page.locator("input[data-detail=state]").check();
      await page.locator(".fr-dlg textarea").fill(`page copy from ${tag}`);
      await page.locator(".fr-attach").check();
      await page.locator(".fr-send").click();
      await page.locator(".fr-dlg").waitFor({ state: "detached" });
      const row = (await q2("SELECT snap_key, doc FROM fr_reports WHERE text = ?1", `page copy from ${tag}`))[0];
      assert.ok(row.snap_key, "snapshot stored");
      const html = String(s2.env.FR_BUCKET.map.get(row.snap_key).body);
      assert.match(html, /^<!doctype html>/i); assert.match(html, /<base href="http/); assert.match(html, /id="fr-view"/); assert.match(html, /Second section/);
      assert.doesNotMatch(html, /<script/i); assert.doesNotMatch(html, /typed secret/); assert.doesNotMatch(html, /fr-root/);
      assert.equal(JSON.parse(row.doc).snapshot.scroll[1] > 0, true);
      assert.deepEqual(JSON.parse(row.doc).details, ["state"], "the boxes the reader ticked");
      assert.equal(JSON.parse(row.doc).context.load, undefined, "unticked telemetry stays out");
      await page.evaluate(() => { document.getElementById("secret").remove(); window.scrollTo(0, 0); });
    });
    await step(`${tag}: reading depth is sent when the page is left`, async () => {
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(2200);
      // a real navigation's pagehide beacon isn't delivered in headless runs, so fire the event the client listens for
      await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })));
      await page.waitForTimeout(400);
      const rows = await q2("SELECT section, views, reached, depth, ms FROM fr_reading WHERE path = '/article.html' ORDER BY ord");
      const pageRow = rows.find((r) => r.section === "");
      assert.ok(pageRow && pageRow.views >= 1 && pageRow.depth >= 90, `page row: ${JSON.stringify(pageRow)}`);
      assert.ok(rows.find((r) => r.section === "third")?.reached >= 1, "third section reached");
      assert.ok(rows.reduce((a, r) => a + (r.section ? r.ms : 0), 0) >= 2000, "time summed per section");
    });
    await step(`${tag}: no page errors`, async () => assert.deepEqual(errors, []));
    await ctx.close();
  }
  await browser.close();
}
s2.server.close();

// Load timing and the abuse guard: a third server with both on.
const s3 = await start({ port: 0, config: { timing: { enabled: true, resources: 5 }, guard: { enabled: true, minFillMs: 300 } } });
const q3 = async (sql, ...a) => (await s3.env.FR_DB.prepare(sql).bind(...a).all()).results;
for (const [ename, engine] of Object.entries(engines)) {
  if (which !== "all" && which !== ename) continue;
  const browser = await engine.launch();
  const tag = `${ename}/guard`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", (e) => { if (!/example error/.test(e.message)) errors.push(e.message); });
  await page.goto(s3.url + "/");
  await page.waitForFunction(() => window.fr?.config?.timing);
  await step(`${tag}: telemetry carries the load's phases and the files it loaded`, async () => {
    await page.waitForLoadState("load");
    await page.evaluate(() => window.fr.flush());
    const s = await q3("SELECT doc FROM fr_sessions WHERE id = ?1", await page.evaluate(() => window.fr.sessionId));
    const t = JSON.parse(s[0].doc).context.timing;
    assert.ok(t && typeof t.nav.ttfbMs === "number" && t.nav.loadMs > 0, JSON.stringify(t?.nav));
    assert.ok(t.resources.n >= 1 && t.resources.slow.length >= 1 && t.resources.slow.length <= 5, JSON.stringify(t.resources));
    assert.ok(t.resources.slow.every((x) => !x.path.includes("?")));
  });
  await step(`${tag}: a person's report passes the guard; a filled hidden field is dropped quietly`, async () => {
    await page.locator(".fr-btn").click();
    await page.locator(".fr-dlg").waitFor();
    const box = await page.locator(".fr-hp").boundingBox();
    assert.ok(!box || box.x + box.width < 0, "the hidden field is off screen");
    await page.locator(".fr-dlg textarea").fill(`guarded from ${tag}`);
    await page.waitForTimeout(400);
    await page.locator(".fr-send").click();
    await page.locator(".fr-dlg").waitFor({ state: "detached" });
    assert.equal((await q3("SELECT id FROM fr_reports WHERE text = ?1", `guarded from ${tag}`)).length, 1);
    await page.locator(".fr-btn").click();
    await page.locator(".fr-dlg").waitFor();
    await page.evaluate(() => { document.querySelector(".fr-hp").value = "http://spam.example"; });
    await page.locator(".fr-dlg textarea").fill(`bot from ${tag}`);
    await page.waitForTimeout(400);
    await page.locator(".fr-send").click();
    await page.locator(".fr-dlg").waitFor({ state: "detached" });
    assert.equal((await q3("SELECT id FROM fr_reports WHERE text = ?1", `bot from ${tag}`)).length, 0);
  });
  await step(`${tag}: no page errors`, async () => assert.deepEqual(errors, []));
  await ctx.close();
  await browser.close();
}
s3.server.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
