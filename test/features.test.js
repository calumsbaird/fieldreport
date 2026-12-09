// 0.2.0: suggested edits, the visit, reading depth, the owner check, one ops view for many apps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./d1.js";
import { createFieldreport, defineConfig, retention } from "../src/worker/index.js";
import { opsRoute, editDiff } from "../src/worker/ops.js";
import { ownerToken } from "../src/worker/api.js";

const ORIGIN = "https://site.test";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";
function req(path, { method = "GET", body, headers = {}, country = "CA", form } = {}) {
  const h = { "user-agent": UA, ...(body !== undefined ? { "content-type": "application/json", origin: ORIGIN } : {}), ...headers };
  const r = new Request(ORIGIN + path, { method, headers: h, body: form ? new URLSearchParams(form) : body === undefined ? undefined : JSON.stringify(body) });
  Object.defineProperty(r, "cf", { value: { country } });
  return r;
}
function setup(config = {}, hooks = {}, envExtra = {}, db = d1()) {
  const env = { FR_DB: db, ...envExtra };
  const fr = createFieldreport(defineConfig({ app: "site", ...config }), hooks);
  const call = async (path, o) => { const res = await fr.handle(req(path, o), env, null); return res ? { status: res.status, body: res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text(), res } : null; };
  return { env, fr, call, db };
}
const ops = async (fr, env, sub, o = {}) => {
  const url = new URL(ORIGIN + (fr.config.ops.path === "/" ? "" : fr.config.ops.path) + sub);
  const r = req(url.pathname + url.search, o);
  const res = await opsRoute(r, env, { db: env.FR_DB }, fr.config, sub.split("?")[0], url, {});
  return { status: res.status, text: await res.text(), res };
};

test("config: new options are off by default; bad ops options throw", () => {
  const c = defineConfig({ app: "x" });
  assert.equal(c.edits.enabled, false);
  assert.equal(c.collect.visit, false);
  assert.equal(c.ops.apps, "self");
  assert.throws(() => defineConfig({ app: "x", ops: { apps: "everything" } }), /ops.apps/);
  assert.throws(() => defineConfig({ app: "x", ops: { path: "ops" } }), /ops.path/);
  assert.equal(defineConfig({ app: "x", ops: { path: "/" } }).ops.path, "/");
  assert.deepEqual(defineConfig({ app: "x", ui: { kinds: ["bug", "edit"] } }).ui.kinds, ["bug"], "edit is not a dialog kind");
});

test("suggested edits: refused when off; stored with before, after and context when on", async () => {
  const edit = { before: "teh cat", after: "the cat", context: "Once teh cat sat.", heading: "Intro", anchor: "intro" };
  const off = setup();
  assert.equal((await off.call("/fr/report", { method: "POST", body: { kind: "edit", text: "typo", edit } })).status, 400);
  const { call, db } = setup({ edits: { enabled: true } });
  assert.equal((await call("/fr/report", { method: "POST", body: { kind: "edit", text: "typo", edit: { before: "a", after: "a" } } })).status, 400, "no change");
  const r = await call("/fr/report", { method: "POST", body: { kind: "edit", text: "typo", edit: { ...edit, extra: "dropped" }, threadKey: "k".repeat(32) } });
  assert.equal(r.status, 200); assert.equal(r.body.thread, true);
  const row = await db.prepare("SELECT kind, doc FROM fr_reports WHERE id = ?1").bind(r.body.id).first();
  assert.equal(row.kind, "edit");
  assert.deepEqual(JSON.parse(row.doc).edit, edit);
  const c = await call("/fr/report", { method: "POST", body: { kind: "comment", text: "unclear", edit: { before: "teh cat", after: "ignored", heading: "Intro" } } });
  assert.equal(c.status, 200);
  assert.deepEqual(JSON.parse((await db.prepare("SELECT doc FROM fr_reports WHERE id = ?1").bind(c.body.id).first()).doc).edit, { before: "teh cat", after: "teh cat", context: "", heading: "Intro", anchor: "" });
  assert.equal((await call("/fr/report", { method: "POST", body: { kind: "comment", text: "x", edit: { before: " " } } })).status, 400, "comment needs a quote");
  assert.equal((await off.call("/fr/report", { method: "POST", body: { kind: "comment", text: "x", edit: { before: "a" } } })).status, 400, "comments are off with edits");
  assert.equal(editDiff("the quick brown fox", "the slow brown fox"), "the <del>quick</del><ins>slow</ins> brown fox");
  assert.equal(editDiff("a <b>", "a <i>"), "a <del>&lt;b&gt;</del><ins>&lt;i&gt;</ins>");
});

test("visit: kept only with the visit category; analytics hook joins the site's own data", async () => {
  const visit = { entry: "/", referrer: "news.example<script>", pages: [{ path: "/", s: 0, depth: 80, ip: "x" }, { path: "/b", s: 30, depth: 20 }], extra: 1 };
  const off = setup();
  const a = await off.call("/fr/report", { method: "POST", body: { kind: "bug", text: "x", visit } });
  assert.equal(JSON.parse((await off.db.prepare("SELECT doc FROM fr_reports WHERE id = ?1").bind(a.body.id).first()).doc).visit, undefined);
  const on = setup({ collect: { visit: true } }, { visit: async (r, env, info) => ({ visitor: "abc", pages: 3, app: info.app }) });
  const b = await on.call("/fr/report", { method: "POST", body: { kind: "bug", text: "x", visit } });
  const doc = JSON.parse((await on.db.prepare("SELECT doc FROM fr_reports WHERE id = ?1").bind(b.body.id).first()).doc);
  assert.deepEqual(doc.visit, { entry: "/", referrer: "news.examplescript", pages: [{ path: "/", s: 0, depth: 80 }, { path: "/b", s: 30, depth: 20 }] });
  assert.deepEqual(doc.analytics, { visitor: "abc", pages: 3, app: "site" });
  const bad = setup({}, { visit: () => { throw new Error("boom"); } });
  assert.equal((await bad.call("/fr/report", { method: "POST", body: { kind: "bug", text: "x" } })).status, 200, "a failing hook never fails a report");
});

test("reading: summed per page and section; needs the category and consent; owner and tests skipped", async () => {
  const body = (first, extra = {}) => ({ path: "/essay", first, depth: first ? 60 : 20, ms: 5000, sections: [{ key: "top", label: "Opening", ord: 0, ms: 2000, reached: first }, { key: "why", label: "Why", ord: 1, ms: 3000, reached: first }, { key: "bad key!", ms: 1 }], ...extra });
  const off = setup();
  assert.equal((await off.call("/fr/read", { method: "POST", body: body(true) })).body.stored, false);
  const { call, db, fr, env } = setup({ collect: { reading: true }, owner: { cookie: "me" } });
  assert.equal((await call("/fr/read", { method: "POST", body: body(true), country: "DE" })).body.stored, false, "EU without consent");
  assert.equal((await call("/fr/read", { method: "POST", body: body(true), country: "DE", headers: { cookie: "fr_consent=reading" } })).body.ok, true);
  await call("/fr/read", { method: "POST", body: body(false) });
  await call("/fr/read", { method: "POST", body: body(true), headers: { cookie: "me=1" } });
  await call("/fr/read", { method: "POST", body: body(true, { webdriver: true }) });
  const rows = (await db.prepare("SELECT section, views, reached, depth, ms FROM fr_reading ORDER BY ord, section").all()).results;
  assert.deepEqual(rows.map((r) => [r.section, r.views, r.reached, r.depth, r.ms]), [["", 1, 0, 80, 10000], ["top", 1, 1, 0, 4000], ["why", 1, 1, 0, 6000]]);
  const page = await ops(fr, env, "/reading");
  assert.match(page.text, /\/essay/); assert.match(page.text, /Why/); assert.match(page.text, /read to 80%/);
  await db.prepare("UPDATE fr_reading SET day = '2000-01-01'").run();
  assert.equal((await retention({ db }, fr.config)).reading, 3);
});

test("owner: hook, plain cookie, and a signed cookie that can't be forged", async () => {
  const plain = setup({ owner: { cookie: "me" }, collect: { telemetry: true } });
  await plain.call("/fr/tel", { method: "POST", body: { sessionId: "s-0001" }, headers: { cookie: "me=1" } });
  assert.equal((await plain.db.prepare("SELECT owner FROM fr_sessions").first()).owner, 1);
  const signed = setup({ owner: { cookie: "me" }, collect: { telemetry: true } }, {}, { FR_OWNER_SECRET: "s3cret" });
  await signed.call("/fr/tel", { method: "POST", body: { sessionId: "s-0002" }, headers: { cookie: "me=1" } });
  await signed.call("/fr/tel", { method: "POST", body: { sessionId: "s-0003" }, headers: { cookie: `me=${await ownerToken("s3cret")}` } });
  assert.deepEqual((await signed.db.prepare("SELECT id, owner FROM fr_sessions ORDER BY id").all()).results.map((r) => r.owner), [0, 1]);
  const hooked = setup({ collect: { telemetry: true } }, { owner: (r) => r.headers.get("x-me") === "yes" });
  await hooked.call("/fr/tel", { method: "POST", body: { sessionId: "s-0004" }, headers: { "x-me": "yes" } });
  assert.equal((await hooked.db.prepare("SELECT owner FROM fr_sessions").first()).owner, 1);
  // the ops page sets the signed cookie, shared with subdomains
  const o = setup({ owner: { cookie: "me", domain: ".site.test" } }, {}, { FR_OWNER_SECRET: "s3cret" });
  const res = await ops(o.fr, o.env, "/owner", { method: "POST", form: { action: "mark" }, headers: { origin: ORIGIN } });
  assert.equal(res.status, 303);
  const sc = res.res.headers.get("set-cookie");
  assert.match(sc, new RegExp(`^me=${await ownerToken("s3cret")};`)); assert.match(sc, /Domain=\.site\.test/); assert.match(sc, /HttpOnly/);
  assert.equal((await ops(o.fr, o.env, "/owner", { method: "POST", form: { action: "mark" }, headers: { origin: "https://evil.test" } })).status, 403);
});

test("ops for many apps: one inbox, per-site filter, sites overview; self stays scoped", async () => {
  const db = d1();
  const a = setup({ app: "blog" }, {}, {}, db), b = setup({ app: "reader" }, {}, {}, db);
  const ra = await a.call("/fr/report", { method: "POST", body: { kind: "bug", text: "blog bug" } });
  await b.call("/fr/report", { method: "POST", body: { kind: "feedback", text: "reader note" } });
  const all = setup({ app: "ops", ops: { apps: "*", path: "/" } }, {}, {}, db);
  const list = await ops(all.fr, all.env, "/");
  assert.match(list.text, /blog bug/); assert.match(list.text, /reader note/); assert.match(list.text, /<th>Site<\/th>/);
  const one = await ops(all.fr, all.env, "/?app=reader");
  assert.doesNotMatch(one.text, /blog bug/); assert.match(one.text, /reader note/);
  const stats = await ops(all.fr, all.env, "/stats");
  assert.match(stats.text, /Every site/); assert.match(stats.text, /href="\/stats\?app=blog"/);
  assert.equal((await ops(all.fr, all.env, `/r/${ra.body.id}`)).status, 200);
  const self = setup({ app: "reader" }, {}, {}, db);
  assert.doesNotMatch((await ops(self.fr, self.env, "/")).text, /blog bug/);
  assert.equal((await ops(self.fr, self.env, `/r/${ra.body.id}`)).status, 404, "another app's report is out of scope");
  const listed = setup({ app: "ops", ops: { apps: ["blog"] } }, {}, {}, db);
  assert.doesNotMatch((await ops(listed.fr, listed.env, "/")).text, /reader note/);
});

test("ops at the root: every path but the API and the policy is ops (behind Access)", async () => {
  const { call } = setup({ app: "ops", ops: { path: "/", apps: "*", accessTeam: "https://t.cloudflareaccess.com", accessAud: "aud" }, privacy: { page: false } });
  assert.equal((await call("/")).status, 403);
  assert.equal((await call("/stats")).status, 403);
  assert.equal((await call("/fr/health")).status, 200);
});

test("page snapshots: stored in R2 only when on, allowed and a bucket is bound; ops serves them sandboxed; retention deletes them", async () => {
  const { r2 } = await import("./d1.js");
  const html = "<!doctype html>\n<html><head></head><body><p>hello</p></body></html>";
  const body = { kind: "bug", text: "see page", snapshot: html, context: { view: { path: "/", viewport: [390, 800], scroll: [0, 120] } } };
  const off = setup({}, {}, { FR_BUCKET: r2() });
  const a = await off.call("/fr/report", { method: "POST", body });
  assert.equal((await off.db.prepare("SELECT snap_key FROM fr_reports WHERE id = ?1").bind(a.body.id).first()).snap_key, null, "off by default");
  const nob = setup({ snapshot: { enabled: true } });
  const b = await nob.call("/fr/report", { method: "POST", body });
  assert.equal((await nob.db.prepare("SELECT snap_key FROM fr_reports WHERE id = ?1").bind(b.body.id).first()).snap_key, null, "no bucket, no snapshot");
  const bucket = r2();
  const on = setup({ snapshot: { enabled: true } }, {}, { FR_BUCKET: bucket });
  assert.equal((await on.call("/fr/report", { method: "POST", body: { ...body, snapshot: "<html>no doctype" } })).status, 400);
  const c = await on.call("/fr/report", { method: "POST", body });
  const row = await on.db.prepare("SELECT snap_key, doc FROM fr_reports WHERE id = ?1").bind(c.body.id).first();
  assert.equal(row.snap_key, `fr/site/${c.body.id}.html`); assert.equal(bucket.map.get(row.snap_key).body, html);
  assert.deepEqual(JSON.parse(row.doc).snapshot, { viewport: [390, 800], scroll: [0, 120], bytes: html.length });
  const crash = await on.call("/fr/report", { method: "POST", body: { ...body, kind: "crash" } });
  assert.equal((await on.db.prepare("SELECT snap_key FROM fr_reports WHERE id = ?1").bind(crash.body.id).first()).snap_key, null, "people's reports only");
  const res = await opsRoute(req(`/fr/ops/r/${c.body.id}/snapshot`), on.env, { db: on.db, bucket }, on.fr.config, `/r/${c.body.id}/snapshot`, new URL(`${ORIGIN}/fr/ops/r/${c.body.id}/snapshot`), {});
  assert.equal(res.status, 200); assert.match(res.headers.get("content-security-policy"), /sandbox; script-src 'none'/);
  const pageRes = await opsRoute(req(`/fr/ops/r/${c.body.id}`), on.env, { db: on.db, bucket }, on.fr.config, `/r/${c.body.id}`, new URL(`${ORIGIN}/fr/ops/r/${c.body.id}`), {});
  assert.match(await pageRes.text(), /<iframe src="\/fr\/ops\/r\/[\w-]+\/snapshot#fr-view" sandbox/);
  await on.db.prepare("UPDATE fr_reports SET created_at = '2000-01-01', updated_at = '2000-01-01'").run();
  await retention({ db: on.db, bucket }, on.fr.config);
  assert.equal(bucket.map.size, 0);
});
