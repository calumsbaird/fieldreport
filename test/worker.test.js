import { test } from "node:test";
import assert from "node:assert/strict";
import { d1, r2 } from "./d1.js";
import { createFieldreport, withFieldreport, retention, defineConfig } from "../src/worker/index.js";
import { allowed, consentAsk, PRESETS } from "../src/config.js";
import { judge, previousVersion, runWatch } from "../src/worker/watch.js";
import { normalisePath } from "../src/worker/requests.js";
import { crashFingerprint } from "../src/worker/api.js";

const ORIGIN = "https://site.test";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1";
function req(path, { method = "GET", body, headers = {}, country = "CA" } = {}) {
  const r = new Request(ORIGIN + path, { method, headers: { "user-agent": UA, ...(body !== undefined ? { "content-type": "application/json", origin: ORIGIN } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  Object.defineProperty(r, "cf", { value: { country } });
  return r;
}
function setup(config = {}, hooks = {}, envExtra = {}) {
  const env = { FR_DB: d1(), FR_ADMIN_TOKEN: "admin-secret-token", FR_AGENT_TOKEN: "agent-secret-token", ...envExtra };
  const fr = createFieldreport(defineConfig({ app: "site", ...config }), hooks);
  const call = async (path, o) => { const res = await fr.handle(req(path, o), env, null); return res ? { status: res.status, body: res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text(), res } : null; };
  return { env, fr, call, db: env.FR_DB };
}

test("config: presets, overrides and validation", () => {
  const c = defineConfig({ app: "blog", preset: "minimal", collect: { telemetry: true } });
  assert.equal(c.collect.telemetry, true);
  assert.equal(c.collect.device, false);
  assert.equal(c.retentionDays.reports, PRESETS.minimal.retentionDays.reports);
  assert.throws(() => defineConfig({ app: "Bad Name" }), /config.app/);
  assert.throws(() => defineConfig({ app: "x", preset: "huge" }), /unknown preset/);
  assert.throws(() => defineConfig({ app: "x", collect: { dna: true } }), /unknown collect category/);
});

test("consent: EU visitors get consent categories off until they agree; others get them on", () => {
  const c = defineConfig({ app: "game", preset: "max" });
  assert.equal(allowed(c, "DE", null).telemetry, false);
  assert.equal(allowed(c, "DE", null).reports, true);
  assert.equal(allowed(c, "DE", ["telemetry"]).telemetry, true);
  assert.equal(allowed(c, "DE", ["telemetry"]).device, false);
  assert.equal(allowed(c, "US", null).telemetry, true);
  assert.equal(allowed(c, "", null).telemetry, false, "unknown country is strict");
  assert.deepEqual(consentAsk(c, "GB"), ["telemetry", "device", "perf", "reading"]);
  assert.deepEqual(consentAsk(c, "CA"), []);
  assert.equal(allowed(defineConfig({ app: "x", privacy: { consentEverywhere: true } }), "US", null).device, false);
});

test("non-fieldreport paths return null", async () => {
  const { call } = setup();
  assert.equal(await call("/"), null);
  assert.equal(await call("/frx/report"), null);
});

test("report: stored with context, thread key hashed, cross-origin refused, retries deduplicated", async () => {
  const { call, db } = setup();
  const body = { id: "rep-0001", kind: "bug", text: "Button does nothing", path: "/shop", build: "b1", sessionId: "sess-0001", deviceId: "d1234567890abcdef", threadKey: "k".repeat(32), state: { view: "shop" }, context: { fps: { p50: 60 }, errors: [{ message: "x" }] } };
  const r = await call("/fr/report", { method: "POST", body });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, id: "rep-0001", dup: false, thread: true });
  const row = await db.prepare("SELECT * FROM fr_reports WHERE id = 'rep-0001'").first();
  assert.equal(row.kind, "bug"); assert.equal(row.source, "web"); assert.equal(row.device, "iPhone"); assert.equal(row.country, "CA");
  assert.equal(row.device_id, "d1234567890abcdef", "standard preset outside consent regions keeps the device id");
  assert.notEqual(row.thread_hash, "k".repeat(32)); assert.equal(row.thread_hash.length, 64);
  const doc = JSON.parse(row.doc);
  assert.deepEqual(doc.state, { view: "shop" }); assert.equal(doc.context.fps.p50, 60);
  assert.equal((await call("/fr/report", { method: "POST", body })).body.dup, true);
  const x = await call("/fr/report", { method: "POST", body: { kind: "bug", text: "hi" }, headers: { origin: "https://evil.test" } });
  assert.equal(x.status, 403);
  assert.equal((await call("/fr/report", { method: "POST", body: { kind: "bug", text: "" } })).status, 400);
  assert.equal((await call("/fr/report")).status, 405);
});

test("report: EU visitor without consent loses device id and state; minimal preset drops telemetry", async () => {
  const { call, db } = setup({ preset: "standard" });
  await call("/fr/report", { method: "POST", country: "FR", body: { id: "rep-eu01", kind: "feature", text: "dark mode", deviceId: "d1234567890abcdef", state: { a: 1 } } });
  const row = await db.prepare("SELECT device_id, doc FROM fr_reports WHERE id = 'rep-eu01'").first();
  assert.equal(row.device_id, "");
  assert.deepEqual(JSON.parse(row.doc).state, { a: 1 }, "state is not a consent category");
  const t = await call("/fr/tel", { method: "POST", country: "FR", body: { sessionId: "sess-eu01" } });
  assert.deepEqual(t.body, { ok: true, stored: false });
  const t2 = await call("/fr/tel", { method: "POST", country: "FR", headers: { cookie: "fr_consent=telemetry" }, body: { sessionId: "sess-eu02", deviceId: "d1234567890abcdef" } });
  assert.deepEqual(t2.body, { ok: true });
  assert.equal((await db.prepare("SELECT device_id FROM fr_sessions WHERE id = 'sess-eu02'").first()).device_id, "", "device not consented");
  const m = setup({ preset: "minimal" });
  assert.deepEqual((await m.call("/fr/tel", { method: "POST", body: { sessionId: "sess-0002" } })).body, { ok: true, stored: false });
});

test("screenshots: inline in D1 without a bucket, in R2 with one; ask preset honoured", async () => {
  const shot = "data:image/jpeg;base64,/9j/4AAQ";
  const a = setup();
  await a.call("/fr/report", { method: "POST", body: { id: "rep-shot1", kind: "bug", text: "s", screenshot: shot } });
  assert.equal((await a.db.prepare("SELECT shot FROM fr_reports WHERE id = 'rep-shot1'").first()).shot, shot);
  const bucket = r2();
  const b = setup({}, {}, { FR_BUCKET: bucket });
  await b.call("/fr/report", { method: "POST", body: { id: "rep-shot2", kind: "bug", text: "s", screenshot: shot } });
  const row = await b.db.prepare("SELECT shot, shot_key FROM fr_reports WHERE id = 'rep-shot2'").first();
  assert.equal(row.shot, null); assert.equal(row.shot_key, "fr/site/rep-shot2.jpeg"); assert.ok(bucket.map.has(row.shot_key));
  const img = await b.call("/fr/admin/reports/rep-shot2/shot", { headers: { authorization: "Bearer admin-secret-token" } });
  assert.equal(img.status, 200); assert.equal(img.res.headers.get("content-type"), "image/jpeg");
  assert.equal((await a.call("/fr/report", { method: "POST", body: { kind: "bug", text: "s", screenshot: "data:text/html;base64,AAAA" } })).status, 400);
  const off = setup({ collect: { screenshot: false } });
  await off.call("/fr/report", { method: "POST", body: { id: "rep-shot3", kind: "bug", text: "s", screenshot: shot } });
  assert.equal((await off.db.prepare("SELECT shot FROM fr_reports WHERE id = 'rep-shot3'").first()).shot, null);
});

test("crashes: same cause on the same build is one report with a count", async () => {
  const { call, db } = setup();
  const crash = (id) => ({ id, kind: "crash", text: "[error] x is undefined at 12", stack: "TypeError\n    at f (https://site.test/app.js?v=1:10:5)", build: "b9" });
  const r1 = await call("/fr/report", { method: "POST", body: crash("crash-001") });
  const r2b = await call("/fr/report", { method: "POST", body: crash("crash-002") });
  assert.equal(r2b.body.id, r1.body.id); assert.equal(r2b.body.dup, true);
  assert.equal((await db.prepare("SELECT count FROM fr_reports WHERE id = ?1").bind(r1.body.id).first()).count, 2);
  assert.notEqual(await crashFingerprint("b9", "a", ""), await crashFingerprint("b10", "a", ""));
});

test("threads: reporter reads and replies with the key; admin adds stages; wrong key is 404", async () => {
  const { call } = setup();
  const key = "a".repeat(32);
  await call("/fr/report", { method: "POST", body: { id: "rep-th01", kind: "bug", text: "broken", threadKey: key } });
  const h = { "x-thread-key": key };
  let t = await call("/fr/reports/rep-th01/thread", { headers: h });
  assert.equal(t.body.stage, "received");
  assert.equal((await call("/fr/reports/rep-th01/thread", { headers: { "x-thread-key": "b".repeat(32) } })).status, 404);
  const ev = await call("/fr/admin/reports/rep-th01/events", { method: "POST", headers: { authorization: "Bearer admin-secret-token" }, body: { stage: "working", text: "On it", by: "agent:triage" } });
  assert.equal(ev.body.stage, "working");
  assert.equal((await call("/fr/admin/reports/rep-th01/events", { method: "POST", body: { stage: "working" } })).status, 401);
  t = await call("/fr/reports/rep-th01/thread", { method: "POST", headers: h, body: { text: "still broken", reopen: true } });
  assert.equal(t.body.stage, "working", "a reporter's reopen does not override the agent's stage");
  assert.deepEqual(t.body.events.map((e) => e.by), ["agent:triage", "reporter"]);
  assert.equal(t.body.events[1].stage, "reopened");
});

test("agent reports: token required, cross-origin allowed, tagged by source, deduped by fingerprint", async () => {
  const { call, db } = setup();
  assert.equal((await call("/fr/agent/report", { method: "POST", body: { text: "x" } })).status, 401);
  const H = { authorization: "Bearer agent-secret-token", origin: "https://ci.example" };
  const r = await call("/fr/agent/report", { method: "POST", headers: H, body: { agent: "e2e-bot", kind: "bug", text: "Checkout 500s", url: "https://site.test/checkout?x=1", selector: "#pay", fingerprint: "checkout-500" } });
  assert.equal(r.status, 200);
  const row = await db.prepare("SELECT kind, source, path, doc FROM fr_reports WHERE id = ?1").bind(r.body.id).first();
  assert.equal(row.source, "agent:e2e-bot"); assert.equal(row.kind, "bug"); assert.equal(row.path, "/checkout");
  assert.equal(JSON.parse(row.doc).context.selector, "#pay");
  const again = await call("/fr/agent/report", { method: "POST", headers: H, body: { agent: "e2e-bot", text: "Checkout 500s again", fingerprint: "checkout-500" } });
  assert.equal(again.body.id, r.body.id);
  const list = await call("/fr/admin/reports?source=agent", { headers: { authorization: "Bearer admin-secret-token" } });
  assert.equal(list.body.reports.length, 1);
});

test("my data: export and delete by device id", async () => {
  const { call, db } = setup();
  const dev = "d1234567890abcdef1234";
  await call("/fr/report", { method: "POST", body: { id: "rep-my01", kind: "bug", text: "mine", deviceId: dev, threadKey: "c".repeat(32) } });
  await call("/fr/tel", { method: "POST", body: { sessionId: "sess-my01", deviceId: dev } });
  const ex = await call("/fr/my-data", { method: "POST", body: { deviceId: dev, action: "export" } });
  assert.equal(ex.body.reports.length, 1); assert.equal(ex.body.sessions.length, 1);
  const del = await call("/fr/my-data", { method: "POST", body: { deviceId: dev, action: "delete" } });
  assert.deepEqual([del.body.reports, del.body.sessions], [1, 1]);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM fr_reports").first()).n, 0);
});

test("health: a visit rule files one report per build and counts repeats; tests and owner skipped", async () => {
  const { call, db } = setup({ owner: { cookie: "me" } });
  const tel = (id, extra = {}) => ({ sessionId: id, build: "b2", context: { errors: [{ message: "boom" }] }, ...extra });
  await call("/fr/tel", { method: "POST", body: tel("sess-h001") });
  await call("/fr/tel", { method: "POST", body: tel("sess-h002") });
  await call("/fr/tel", { method: "POST", body: tel("sess-h003"), headers: { cookie: "me=1" } });
  await call("/fr/tel", { method: "POST", body: tel("sess-h004"), headers: { "user-agent": "HeadlessChrome" } });
  const rows = (await db.prepare("SELECT kind, source, count, text FROM fr_reports").all()).results;
  assert.equal(rows.length, 1); assert.equal(rows[0].kind, "health"); assert.equal(rows[0].source, "server"); assert.equal(rows[0].count, 2);
  const s = (await db.prepare("SELECT id, owner, test FROM fr_sessions ORDER BY id").all()).results;
  assert.deepEqual(s.map((x) => [x.owner, x.test]), [[0, 0], [0, 0], [1, 0], [0, 1]]);
});

test("custom rules from hooks run on telemetry", async () => {
  const { call, db } = setup({}, { rules: [{ id: "no-ammo", label: "Players ran out of ammo", check: (d) => (d.context?.fps?.p50 === 1 ? { p: 1 } : null) }] });
  await call("/fr/tel", { method: "POST", body: { sessionId: "sess-c001", build: "b", context: { fps: { p50: 1 } } } });
  assert.equal((await db.prepare("SELECT text FROM fr_reports").first()).text, "Players ran out of ammo");
});

test("notify: posts ids only, debounced", async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, o) => { calls.push({ u, body: JSON.parse(o.body), auth: o.headers.authorization }); return new Response("{}"); };
  try {
    const { call } = setup({}, {}, { FR_NOTIFY_URL: "https://hooks.example/x", FR_NOTIFY_TOKEN: "t0k" });
    await call("/fr/report", { method: "POST", body: { id: "rep-n001", kind: "bug", text: "secret details" } });
    await call("/fr/report", { method: "POST", body: { id: "rep-n002", kind: "bug", text: "more" } });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].auth, "Bearer t0k");
    assert.equal(calls[0].body.id, "rep-n001");
    assert.ok(!JSON.stringify(calls[0].body).includes("secret details"));
  } finally { globalThis.fetch = orig; }
});

test("config.json, client.js, health and the privacy page", async () => {
  const { call } = setup({ preset: "max", privacy: { contact: "privacy@site.test" } });
  const c = await call("/fr/config.json", { country: "DE" });
  assert.deepEqual(c.body.consent.ask, ["telemetry", "device", "perf", "reading"]);
  assert.equal(c.body.allow.telemetry, false);
  const c2 = await call("/fr/config.json", { country: "DE", headers: { cookie: "fr_consent=telemetry,device" } });
  assert.equal(c2.body.allow.telemetry, true); assert.equal(c2.body.consent.decided, true);
  const js = await call("/fr/client.js");
  assert.match(js.body, /export function init/);
  assert.equal((await call("/fr/health")).body.db, true);
  const p = await call("/privacy", { country: "DE" });
  assert.match(p.body, /What we collect/); assert.match(p.body, /only if you agree/); assert.match(p.body, /privacy@site\.test/);
  const off = setup({ privacy: { page: false } });
  assert.equal(await off.call("/privacy"), null);
});

test("ops pages need Access; admin API needs the token", async () => {
  const { call } = setup({ ops: { accessTeam: "https://t.cloudflareaccess.com", accessAud: "aud" } });
  assert.equal((await call("/fr/ops")).status, 403);
  assert.equal((await call("/fr/admin/reports")).status, 401);
  assert.equal((await call("/fr/admin/reports", { headers: { authorization: "Bearer wrong" } })).status, 401);
  assert.equal((await call("/fr/admin/reports", { headers: { authorization: "Bearer admin-secret-token" } })).status, 200);
});

test("withFieldreport: routes first, request log per minute, scheduled runs jobs", async () => {
  const env = { FR_DB: d1() };
  const w = withFieldreport({ app: "site", requests: { skip: ["/skip"] } }, { fetch: async (r) => new Response("hi", { status: new URL(r.url).pathname === "/missing" ? 404 : 200 }) });
  for (const p of ["/a/123", "/a/456", "/missing", "/skip/x", "/fr/health"]) await w.fetch(req(p), env, null);
  const rows = (await env.FR_DB.prepare("SELECT path, status, n FROM fr_requests ORDER BY path").all()).results;
  assert.deepEqual(rows.map((r) => [r.path, r.status, r.n]), [["/a/:id", 2, 2], ["/missing", 4, 1]]);
  const out = await w.fieldreport.scheduled({}, env, null);
  assert.ok(out.retention && out.health && out.watch);
  assert.equal(out.watch.off, "config.watch.worker not set");
  assert.equal(normalisePath("/u/3f2a9b7c1d/edit?x=1"), "/u/:id/edit");
});

test("retention deletes old rows and screenshots", async () => {
  const env = { FR_DB: d1(), FR_BUCKET: r2() };
  const fr = createFieldreport({ app: "site", preset: "minimal" });
  const old = new Date(Date.now() - 400 * 864e5).toISOString(), mid = new Date(Date.now() - 60 * 864e5).toISOString();
  const ins = (id, at, key) => env.FR_DB.prepare("INSERT INTO fr_reports (id, app, kind, doc, shot_key, created_at, updated_at) VALUES (?1, 'site', 'bug', '{}', ?3, ?2, ?2)").bind(id, at, key).run();
  await ins("old-0001", old, null); await ins("mid-0001", mid, "fr/site/mid.jpeg"); await env.FR_BUCKET.put("fr/site/mid.jpeg", new Uint8Array(1));
  const r = await retention({ db: env.FR_DB, bucket: env.FR_BUCKET }, fr.config);
  assert.equal(r.reports, 1); assert.equal(r.screenshots, 1);
  assert.equal(env.FR_BUCKET.map.size, 0);
  // more than one batch: every object goes, and no row is cleared without its object being deleted
  for (let i = 0; i < 1105; i++) { await ins(`many-${i}`, mid, `fr/site/m${i}.jpeg`); await env.FR_BUCKET.put(`fr/site/m${i}.jpeg`, new Uint8Array(1)); }
  const r2b = await retention({ db: env.FR_DB, bucket: env.FR_BUCKET }, fr.config);
  assert.equal(r2b.screenshots, 1105); assert.equal(env.FR_BUCKET.map.size, 0);
});

test("review fixes: reserved health ids, allow-listed context, crash screenshots need auto, body cap, admin CSRF", async () => {
  const { call, db, env, fr } = setup({ preset: "standard" });
  // a visitor can't squat a health report's id
  const sq = await call("/fr/report", { method: "POST", body: { id: "health-0123456789abcdef0123", kind: "bug", text: "x" } });
  assert.notEqual(sq.body.id, "health-0123456789abcdef0123");
  // EU, no consent: no tap target text, no nested ids, no telemetry numbers
  await call("/fr/report", { method: "POST", country: "DE", body: { id: "rep-filt1", kind: "crash", text: "boom", screenshot: "data:image/jpeg;base64,/9j/4AAQ",
    context: { view: { path: "/a", target: { tag: "a", text: "jane@example.com", deviceId: "d1234567890abcdef" }, deviceId: "d1234567890abcdef" }, fps: { p50: 60 }, memory: { heapMB: 3 }, errors: [{ message: "m", deviceId: "zz" }] } } });
  const row = await db.prepare("SELECT doc, shot FROM fr_reports WHERE id = 'rep-filt1'").first();
  assert.doesNotMatch(row.doc, /jane|d1234567890abcdef|zz/); assert.equal(JSON.parse(row.doc).context.fps, undefined);
  assert.equal(row.shot, null, "crash screenshots need screenshot: auto");
  // chunked body over the cap is refused without reading it all
  const big = new ReadableStream({ i: 0, pull(c) { if (this.i++ > 200) c.close(); else c.enqueue(new Uint8Array(64 * 1024)); } });
  const r = new Request(ORIGIN + "/fr/tel", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: big, duplex: "half" });
  Object.defineProperty(r, "cf", { value: { country: "CA" } });
  assert.equal((await fr.handle(r, env, null)).status, 413);
  // admin POST from another site with an Access cookie (no bearer) is refused
  const x = await call("/fr/admin/erase", { method: "POST", body: { deviceId: "d1234567890abcdef" }, headers: { origin: "https://evil.test", "sec-fetch-site": "cross-site" } });
  assert.equal(x.status, 403);
  // agent url that doesn't parse is a 200 with no path, not a 500
  const ag = await call("/fr/agent/report", { method: "POST", headers: { authorization: "Bearer agent-secret-token" }, body: { agent: "bot", text: "t", url: "http://[" } });
  assert.equal(ag.status, 200);
  // lowercase consent regions still work
  assert.equal(allowed(defineConfig({ app: "a", preset: "standard", privacy: { consentRegions: ["de"] } }), "DE", null).telemetry, false);
});

test("watch: judges a bad build and rolls back the deploy that shipped it", async () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  const iso = (minAgo) => new Date(now - minAgo * 6e4).toISOString();
  const rows = [];
  for (let i = 0; i < 20; i++) rows.push({ build: "old", at: iso(200 + i), errors: i < 1 ? 1 : 0 });
  for (let i = 0; i < 12; i++) rows.push({ build: "new", at: iso(30 - i), errors: i < 6 ? 1 : 0 });
  const w = defineConfig({ app: "x" }).watch;
  const v = judge(rows, now, w);
  assert.equal(v.build, "new"); assert.equal(v.bad, true);
  assert.equal(judge(rows.map((r) => ({ ...r, errors: 0 })), now, w).bad, false);
  const deps = [
    { created_on: iso(35), versions: [{ version_id: "v2", percentage: 100 }] },
    { created_on: iso(40), versions: [{ version_id: "v2", percentage: 10 }, { version_id: "v1", percentage: 90 }] },
    { created_on: iso(500), versions: [{ version_id: "v1", percentage: 100 }] },
  ];
  assert.deepEqual(previousVersion(deps), { from: "v2", to: "v1", deployedAt: iso(40) });
  // end to end through D1
  const env = { FR_DB: d1(), CF_API_TOKEN: "t", CF_ACCOUNT_ID: "acc" };
  for (const [i, r] of rows.entries()) await env.FR_DB.prepare("INSERT INTO fr_sessions (id, app, build, errors, doc, created_at, updated_at) VALUES (?1, 'x', ?2, ?3, '{}', ?4, ?4)").bind(`s-${i}-xxxx`, r.build, r.errors, r.at).run();
  const posted = [];
  const fetchImpl = async (u, o = {}) => { if (o.method === "POST") { posted.push(JSON.parse(o.body)); return new Response("{}"); } return new Response(JSON.stringify({ result: { deployments: deps } })); };
  // off by default: report only
  const def = await runWatch(env, { db: env.FR_DB }, createFieldreport({ app: "x", watch: { worker: "x-worker" } }).config, { nowMs: now, fetchImpl });
  assert.equal(def.rollback.done, false); assert.match(def.rollback.why, /rollback is false/);
  await env.FR_DB.prepare("DELETE FROM fr_reports").run();
  // on, but client-reported errors alone (forgeable) don't roll back: the Worker's own 5xx must rise too
  const fr = createFieldreport({ app: "x", watch: { worker: "x-worker", rollback: true } });
  const quiet = await runWatch(env, { db: env.FR_DB }, fr.config, { nowMs: now, fetchImpl });
  assert.equal(quiet.rollback.done, false); assert.match(quiet.rollback.why, /5xx/); assert.equal(posted.length, 0);
  await env.FR_DB.prepare("DELETE FROM fr_reports").run();
  const rq = (minAgo, status, n) => env.FR_DB.prepare("INSERT INTO fr_requests (app, minute, path, status, country, bot, n) VALUES ('x', ?1, '/', ?2, '', 0, ?3)").bind(iso(minAgo).slice(0, 16), status, n).run();
  await rq(300, 2, 1000); await rq(300, 5, 1); await rq(10, 2, 100); await rq(10, 5, 20);
  const out = await runWatch(env, { db: env.FR_DB }, fr.config, { nowMs: now, fetchImpl });
  assert.equal(out.filed, true); assert.equal(out.rollback.done, true);
  assert.equal(posted[0].versions[0].version_id, "v1");
  const again = await runWatch(env, { db: env.FR_DB }, fr.config, { nowMs: now, fetchImpl });
  assert.equal(again.filed, false, "once per build");
});
