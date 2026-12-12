// 0.5.0: load timing (config.timing) and the abuse guard (config.guard).
import { test } from "node:test";
import assert from "node:assert/strict";
import { d1, r2 } from "./d1.js";
import { createFieldreport, defineConfig } from "../src/worker/index.js";
import { clientConfig } from "../src/config.js";
import { timingHtml } from "../src/worker/ops.js";

const ORIGIN = "https://site.test";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";
function setup(config = {}, { env: extra = {}, hooks = {} } = {}) {
  const env = { FR_DB: d1(), ...extra };
  const fr = createFieldreport(defineConfig({ app: "site", ...config }), hooks);
  const call = async (path, body, { ip = "203.0.113.9", cookie = "" } = {}) => {
    const r = new Request(ORIGIN + path, { method: body ? "POST" : "GET", headers: { "user-agent": UA, "cf-connecting-ip": ip, ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json", origin: ORIGIN } : {}) }, body: body ? JSON.stringify(body) : undefined });
    Object.defineProperty(r, "cf", { value: { country: "CA" } });
    const res = await fr.handle(r, env, null); return { status: res.status, body: await res.json(), headers: res.headers };
  };
  const doc = async (id) => JSON.parse((await env.FR_DB.prepare("SELECT doc FROM fr_reports WHERE id = ?1").bind(id).first()).doc);
  const count = async () => (await env.FR_DB.prepare("SELECT COUNT(*) AS n FROM fr_reports").first()).n;
  return { call, doc, count, env, fr };
}
const timing = {
  nav: { dnsMs: 12, waitMs: 6400, downloadMs: 30, ttfbMs: 6500, fcpMs: 6600, transferKB: 14.2, htmlKB: 60, evil: "x" },
  server: [{ name: "usage", ms: 6300.5, desc: "Cloudflare analytics" }, { name: "<b>", ms: 1 }],
  resources: { n: 3, kb: 40, byType: { script: 2, img: 1 }, slow: [{ path: "/app.js?token=secret#x", type: "script", ms: 300, start: 6700, kb: 30, cached: false, extra: "dropped" }] },
};

test("timing: off by default; on, kept with telemetry and stripped of queries", async () => {
  const off = setup({ preset: "standard" });
  const a = await off.call("/fr/report", { kind: "bug", text: "slow", context: { load: { ttfbMs: 1 }, timing } });
  assert.equal((await off.doc(a.body.id)).context.timing, undefined, "not kept unless config.timing is on");
  assert.equal(clientConfig(defineConfig({ app: "x" })).timing, null);

  const on = setup({ preset: "standard", timing: { enabled: true, resources: 5 } });
  assert.deepEqual(clientConfig(on.fr.config).timing, { resources: 5 });
  const b = await on.call("/fr/report", { kind: "bug", text: "slow", context: { timing } });
  const t = (await on.doc(b.body.id)).context.timing;
  assert.equal(t.nav.waitMs, 6400); assert.equal(t.nav.evil, undefined, "numbers only");
  assert.equal(t.server[0].name, "usage");
  assert.equal(t.resources.slow[0].path, "/app.js", "no query string or fragment");
  assert.equal(t.resources.slow[0].extra, undefined);

  const min = setup({ preset: "minimal", timing: { enabled: true } });
  const c = await min.call("/fr/report", { kind: "bug", text: "slow", context: { timing } });
  assert.equal((await min.doc(c.body.id)).context.timing, undefined, "timing rides on the telemetry category");

  const h = timingHtml(t);
  assert.match(h, /Server wait/); assert.match(h, /6,400 ms/); assert.match(h, /&lt;b&gt;/); assert.ok(!h.includes("<b>"));
});

test("guard: off by default, so nothing is limited", async () => {
  const { call } = setup({ preset: "minimal" });
  for (let i = 0; i < 15; i++) assert.equal((await call("/fr/report", { kind: "bug", text: `n${i}`, fillMs: 1 })).status, 200);
});

test("guard: hourly limit per visitor, others unaffected, a proven owner exempt", async () => {
  const { call, count } = setup({ preset: "minimal", owner: { cookie: "own" }, guard: { enabled: true, perHour: { report: 3 } } }, { hooks: { owner: (req) => /own=1/.test(req.headers.get("cookie") || "") } });
  for (let i = 0; i < 3; i++) assert.equal((await call("/fr/report", { kind: "bug", text: `a${i}`, fillMs: 5000 })).status, 200);
  const over = await call("/fr/report", { kind: "bug", text: "a4", fillMs: 5000 });
  assert.equal(over.status, 429); assert.ok(Number(over.headers.get("retry-after")) > 0); assert.match(over.body.error, /too many/);
  assert.equal((await call("/fr/report", { kind: "bug", text: "b", fillMs: 5000 }, { ip: "198.51.100.1" })).status, 200, "another visitor");
  assert.equal((await call("/fr/report", { kind: "bug", text: "o", fillMs: 5000 }, { cookie: "own=1" })).status, 200, "the owner");
  assert.equal(await count(), 5);
});

test("guard: an unsigned owner cookie can be copied, so it doesn't get past the guard", async () => {
  const { call } = setup({ preset: "minimal", owner: { cookie: "own" }, guard: { enabled: true, perHour: { report: 1 } } });
  assert.equal((await call("/fr/report", { kind: "bug", text: "a", fillMs: 5000 }, { cookie: "own=1" })).status, 200);
  assert.equal((await call("/fr/report", { kind: "bug", text: "b", fillMs: 5000 }, { cookie: "own=1" })).status, 429);
});

test("guard: no IP address is stored, and counters expire with the cron", async () => {
  const { call, env, fr } = setup({ preset: "standard", guard: { enabled: true } });
  await call("/fr/tel", { v: 1, sessionId: "s".repeat(12), context: {} });
  const rows = (await env.FR_DB.prepare("SELECT k, until FROM fr_counts").all()).results;
  assert.equal(rows.length, 1); assert.ok(!rows[0].k.includes("203.0.113.9"));
  const out = await fr.scheduled(null, env, null, { nowMs: Date.now() + 2 * 3600e3, fetchImpl: async () => new Response("{}") });
  assert.equal(out.counts, 1);
});

test("guard: honeypot and too-fast sends are dropped quietly", async () => {
  const { call, count } = setup({ preset: "minimal", guard: { enabled: true } });
  assert.deepEqual((await call("/fr/report", { kind: "bug", text: "spam", hp: "http://x", fillMs: 9000 })).body, { ok: true, stored: false });
  assert.deepEqual((await call("/fr/report", { kind: "bug", text: "spam", fillMs: 200 })).body, { ok: true, stored: false });
  assert.equal(await count(), 0);
  assert.equal((await call("/fr/report", { kind: "crash", text: "boom", fillMs: 1 })).body.ok, true, "crashes have no dialog");
  assert.equal(await count(), 1);
});

test("guard: daily caps on reports and on stored images", async () => {
  const shot = "data:image/png;base64," + "A".repeat(800 * 1024);
  const { call, doc, count } = setup({ preset: "minimal", collect: { screenshot: "report" }, guard: { enabled: true, perHour: { report: 0 }, perDay: { reports: 3, storedMB: 1 } } }, { env: { FR_BUCKET: r2() } });
  const a = await call("/fr/report", { kind: "bug", text: "one", fillMs: 5000, screenshot: shot });
  assert.equal((await doc(a.body.id)).dropped, undefined);
  const b = await call("/fr/report", { kind: "bug", text: "two", fillMs: 5000, screenshot: shot });
  assert.match((await doc(b.body.id)).dropped, /storage cap/, "kept without the image");
  await call("/fr/report", { kind: "bug", text: "three", fillMs: 5000 });
  const d = await call("/fr/report", { kind: "bug", text: "four", fillMs: 5000 });
  assert.equal(d.status, 429); assert.match(d.body.error, /today/);
  assert.equal(await count(), 3);
});

test("guard: Turnstile is checked only when the site key and secret are both set", async () => {
  const seen = [];
  const fetch = async (u, init) => { seen.push([u, init.body.get("response"), init.body.get("remoteip")]); return Response.json({ success: init.body.get("response") === "good" }); };
  const cfg = { preset: "minimal", guard: { enabled: true, turnstile: { siteKey: "0xSITE" } } };
  const noSecret = setup(cfg, { hooks: { fetch } });
  assert.equal((await noSecret.call("/fr/report", { kind: "bug", text: "x", fillMs: 5000 })).status, 200);
  assert.equal(clientConfig(noSecret.fr.config).guard.turnstile, "0xSITE");
  const { call } = setup(cfg, { env: { FR_TURNSTILE_SECRET: "s" }, hooks: { fetch } });
  assert.equal((await call("/fr/report", { kind: "bug", text: "x", fillMs: 5000 })).status, 403);
  assert.equal((await call("/fr/report", { kind: "bug", text: "x", fillMs: 5000, turnstile: "bad" })).status, 403);
  assert.equal((await call("/fr/report", { kind: "bug", text: "x", fillMs: 5000, turnstile: "good" })).status, 200);
  assert.deepEqual(seen.at(-1), ["https://challenges.cloudflare.com/turnstile/v0/siteverify", "good", "203.0.113.9"]);
});

test("guard: config is validated", () => {
  assert.throws(() => defineConfig({ app: "x", guard: { perHour: { report: -1 } } }), /report/);
  assert.throws(() => defineConfig({ app: "x", timing: { resources: 1.5 } }), /timing.resources/);
});
