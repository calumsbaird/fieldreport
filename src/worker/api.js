// The /fr/* routes: reports, telemetry, threads, the visitor's own data, agent reports and the admin API.
import { allowed, CLIENT_KINDS } from "../config.js";
import { json, err, str, num, idOk, keyOk, nowIso, sameOrigin, readJson, sha256Hex, safeEqual, bearer, cookie, later, deviceClass, isTest, country, shortHash } from "./http.js";
import { putShot, getShot, thread, addEvent, STAGES, deleteShots } from "./store.js";
import { notify } from "./notify.js";
import { healthOnTel } from "./health.js";

const SHOT_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const PEOPLE = new Set(["bug", "feature", "feedback", "survey"]);
/** A sender's own id for a report (so retries dedupe), unless malformed or in the server's reserved `health-` space. */
const clientId = (id) => (idOk(id) && !/^health-/i.test(id) ? id : crypto.randomUUID());
const AGENT_KINDS = new Set(["agent", "bug", "feature", "feedback"]);

/** What this visitor accepted: array of categories, or null when they never decided (cookie fr_consent). */
export function consented(request) {
  const c = cookie(request, "fr_consent");
  if (c === null) return null;
  return c === "none" ? [] : c.split(",").map((s) => s.trim()).filter(Boolean);
}

/** Per-request privacy context. */
export function visitor(cfg, request) {
  const cc = country(request);
  const ua = request.headers.get("user-agent") || "";
  return {
    country: cc, ua, device: deviceClass(ua), consented: consented(request),
    allow: allowed(cfg, cc, consented(request)),
    owner: cfg.owner.cookie ? cookie(request, cfg.owner.cookie) === "1" : false,
  };
}

// Shallow copy of an object keeping only finite numbers (and null), at most `max` keys with short names.
function numsOnly(o, max = 20) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(o).slice(0, max)) if (/^\w{1,30}$/.test(k) && (v === null || (typeof v === "number" && Number.isFinite(v)))) out[k] = v;
  return out;
}
const numArr = (a, n) => (Array.isArray(a) ? a.slice(0, n).map((x) => (typeof x === "number" && Number.isFinite(x) ? x : 0)) : undefined);

/** Where on the page and what was last tapped. The tapped element's text is never kept; the element itself needs `reading`. */
function viewOf(v, allow) {
  if (!v || typeof v !== "object") return undefined;
  const out = { path: str(v.path, 300), scroll: numArr(v.scroll, 2), viewport: numArr(v.viewport, 2) };
  const t = v.target;
  if (allow.reading && t && typeof t === "object") out.target = { tag: str(t.tag, 20), id: str(t.id, 60), cls: str(t.cls, 80), rect: numArr(t.rect, 4), x: num(t.x), y: num(t.y), t: num(t.t) };
  return out;
}

/**
 * Keeps only what the policy allows from a client report or telemetry doc. Allow-list: every kept field is named here
 * with its type and size; anything else, at any depth, is dropped.
 */
export function filterDoc(d, allow, cfg) {
  const out = {};
  const ctx = d.context && typeof d.context === "object" ? d.context : {};
  const keep = {};
  // always kept with a report the site may receive: where it happened, the errors, the screen (no identifiers)
  keep.view = viewOf(ctx.view, allow);
  if (Array.isArray(ctx.errors)) keep.errors = ctx.errors.slice(-10).map((e) => (typeof e === "string" ? str(e, 500) : e && typeof e === "object" ? { message: str(e.message, 500), stack: str(e.stack, 2000), t: num(e.t) } : null)).filter(Boolean);
  keep.screen = numArr(ctx.screen, 3);
  if (ctx.env && typeof ctx.env === "object") keep.env = { webdriver: !!ctx.env.webdriver, lang: str(ctx.env.lang, 20), theme: str(ctx.env.theme, 10) };
  // numbers about this visit: the telemetry category
  if (allow.telemetry) {
    keep.load = numsOnly(ctx.load);
    for (const k of ["fps", "memory", "longTasks", "vitals"]) keep[k] = numsOnly(ctx[k]);
  }
  if (allow.perf && ctx.spans && typeof ctx.spans === "object") keep.spans = Object.fromEntries(Object.entries(ctx.spans).slice(0, 50).map(([k, v]) => [str(k, 40), numsOnly(v)]));
  if (allow.perf) keep.gpu = numsOnly(ctx.gpu, 50);
  if (allow.state && d.state !== undefined) out.state = JSON.stringify(d.state).length <= 16384 ? d.state : { truncated: true };
  if (allow.state && d.plugins && typeof d.plugins === "object") {
    // plugin context is app state: allowed with `state`. Each plugin's part is capped.
    out.plugins = Object.fromEntries(Object.entries(d.plugins).slice(0, 20).map(([k, v]) => [k.slice(0, 40), JSON.stringify(v ?? null).length <= 4096 ? v : { truncated: true }]));
  }
  if (d.cause) out.cause = str(d.cause, 40);
  if (d.stack) out.stack = str(d.stack, 8000);
  if (d.rating !== undefined) out.rating = num(d.rating);
  if (d.question) out.question = str(d.question, 300);
  for (const k of Object.keys(keep)) if (keep[k] === undefined) delete keep[k];
  out.context = keep;
  return out;
}

/** Fingerprint of a crash: same message and top stack frame on the same build = one report with a count. */
export async function crashFingerprint(build, text, stack) {
  const msg = String(text || "").replace(/\d+/g, "#").slice(0, 200);
  const frame = String(stack || "").split("\n").map((l) => l.trim()).find((l) => /:\d+:\d+/.test(l)) || "";
  return shortHash(`crash|${build}|${msg}|${frame.replace(/\?[^:)]*/, "")}`);
}

async function storeReport(b, cfg, { id, app, kind, source, build, path, sessionId, deviceId, cc, device, text, fingerprint, test, owner, threadHash, shotUrl, doc }) {
  const at = nowIso();
  if (fingerprint) {
    const dup = await b.db.prepare("SELECT id FROM fr_reports WHERE app = ?1 AND fingerprint = ?2 AND created_at >= ?3 ORDER BY created_at DESC LIMIT 1")
      .bind(app, fingerprint, nowIso(Date.now() - 7 * 864e5)).first();
    if (dup) {
      await b.db.prepare("UPDATE fr_reports SET count = count + 1, updated_at = ?2 WHERE id = ?1").bind(dup.id, at).run();
      return { id: dup.id, dup: true };
    }
  }
  const s = await putShot(b, app, id, shotUrl);
  await b.db.prepare(
    "INSERT INTO fr_reports (id, app, kind, source, build, path, session_id, device_id, country, device, text, fingerprint, count, test, owner, thread_hash, shot, shot_key, doc, created_at, updated_at) " +
    "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?19)",
  ).bind(id, app, kind, source, str(build, 64), str(path, 300), sessionId || null, deviceId || "", cc || "", device || "", str(text, cfg.limits.text), fingerprint || "",
    test ? 1 : 0, owner ? 1 : 0, threadHash || "", s.shot, s.shot_key, JSON.stringify(doc), at).run();
  return { id, dup: false, at };
}

/** POST {base}/report: a report from the page (bug, feature, feedback, survey, crash). */
async function postReport(request, env, b, cfg, hooks, ctx) {
  const v = visitor(cfg, request);
  const r = await readJson(request, cfg.limits.report);
  if (r.error) return err(r.status, r.error);
  const d = r.doc;
  const kind = CLIENT_KINDS.has(d.kind) ? d.kind : "bug";
  if (kind === "crash" ? !v.allow.crashes : !v.allow.reports) return json({ ok: true, stored: false, reason: "not collected by this site's policy" });
  let shotUrl = null;
  if (d.screenshot != null && (kind === "crash" ? v.allow.screenshot === "auto" : v.allow.screenshot)) {
    if (typeof d.screenshot !== "string" || !SHOT_RE.test(d.screenshot)) return err(400, "screenshot must be an image data URL");
    if (d.screenshot.length > cfg.limits.screenshot) return err(413, "screenshot too large");
    shotUrl = d.screenshot;
  }
  const text = str(d.text, cfg.limits.text).trim();
  if (PEOPLE.has(kind) && !text && d.rating == null) return err(400, "text missing");
  const id = clientId(d.id);
  const exists = await b.db.prepare("SELECT id FROM fr_reports WHERE id = ?1").bind(id).first();
  if (exists) return json({ ok: true, id, dup: true }); // a retried send
  const build = str(d.build, 64);
  const fingerprint = kind === "crash" ? await crashFingerprint(build, text, d.stack) : "";
  const threadHash = PEOPLE.has(kind) && keyOk(d.threadKey) ? await sha256Hex(d.threadKey) : "";
  const doc = filterDoc(d, v.allow, cfg);
  const test = isTest(v.ua, d.context?.env?.webdriver);
  const res = await storeReport(b, cfg, {
    id, app: cfg.app, kind, source: "web", build, path: str(d.path, 300), sessionId: idOk(d.sessionId) ? d.sessionId : null,
    deviceId: v.allow.device && idOk(d.deviceId) ? d.deviceId : "", cc: v.country, device: v.device, text, fingerprint, test, owner: v.owner, threadHash, shotUrl, doc,
  });
  if (!res.dup && !test) await later(ctx, afterReport(env, b, cfg, hooks, { id: res.id, kind, source: "web", text, build, at: res.at }));
  return json({ ok: true, id: res.id, dup: res.dup, thread: !!threadHash });
}

async function afterReport(env, b, cfg, hooks, report) {
  if (hooks.onReport) { try { await hooks.onReport(report, env); } catch { /* a hook never fails a report */ } }
  await notify(env, b, cfg, { app: cfg.app, id: report.id, kind: report.kind, source: report.source, reason: `new ${report.kind}` });
}

/** POST {base}/tel: one visit's telemetry doc, upserted by sessionId. Health rules run on it. */
async function postTel(request, env, b, cfg, hooks, ctx) {
  const v = visitor(cfg, request);
  if (!v.allow.telemetry) return json({ ok: true, stored: false });
  const r = await readJson(request, cfg.limits.body);
  if (r.error) return err(r.status, r.error);
  const d = r.doc;
  if (!idOk(d.sessionId)) return err(400, "sessionId missing or malformed");
  const at = nowIso();
  const doc = filterDoc(d, v.allow, cfg);
  doc.stages = Array.isArray(d.stages) ? d.stages.slice(0, 50).filter(Array.isArray).map(([n, ms]) => [str(n, 40), num(ms)]) : undefined;
  doc.visibleS = num(d.visibleS);
  doc.path = str(d.path, 300);
  const errors = Array.isArray(d.context?.errors) ? Math.min(Number(d.errorCount) || d.context.errors.length, 1e6) : 0;
  const test = isTest(v.ua, d.context?.env?.webdriver);
  await b.db.prepare(
    "INSERT INTO fr_sessions (id, app, build, device_id, country, device, errors, crashes, test, owner, doc, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12) " +
    "ON CONFLICT(id) DO UPDATE SET build = ?3, errors = MAX(errors, ?7), crashes = MAX(crashes, ?8), test = MAX(test, ?9), owner = MAX(owner, ?10), doc = ?11, updated_at = ?12 WHERE app = ?2",
  ).bind(d.sessionId, cfg.app, str(d.build, 64), v.allow.device && idOk(d.deviceId) ? d.deviceId : "", v.country, v.device, errors, Math.min(Number(d.crashReports) || 0, 1000),
    test ? 1 : 0, v.owner ? 1 : 0, JSON.stringify(doc), at).run();
  if (!test && !v.owner) await later(ctx, healthOnTel(env, b, cfg, hooks, d, { country: v.country, device: v.device }));
  return json({ ok: true });
}

/** GET/POST {base}/reports/<id>/thread: the reporting device (X-Thread-Key) reads its thread and replies. */
async function threadRoute(request, env, b, cfg, ctx, id) {
  const row = idOk(id) ? await b.db.prepare("SELECT id, kind, text, created_at, thread_hash FROM fr_reports WHERE id = ?1 AND app = ?2").bind(id, cfg.app).first() : null;
  const key = request.headers.get("x-thread-key") || "";
  if (!row || !row.thread_hash || !keyOk(key) || !(await safeEqual(await sha256Hex(key), row.thread_hash))) return err(404, "not found");
  if (request.method === "POST") {
    const r = await readJson(request, 8 * 1024);
    if (r.error) return err(r.status, r.error);
    const text = str(r.doc.text, 2000).trim();
    if (!text) return err(400, "text missing");
    const n = await b.db.prepare("SELECT COUNT(*) AS c FROM fr_events WHERE report_id = ?1").bind(id).first();
    if (n.c >= cfg.limits.threadEvents) return err(413, "thread is full");
    const stage = r.doc.reopen === true ? "reopened" : "";
    await addEvent(b.db, id, { text, by: "reporter", stage });
    await later(ctx, notify(env, b, cfg, { app: cfg.app, id, kind: row.kind, source: "web", reason: stage ? "reporter reopened" : "reporter follow-up" }));
  }
  return json({ ok: true, id, kind: row.kind, text: row.text, created_at: row.created_at, ...(await thread(b.db, id, cfg.limits.threadEvents)) });
}

/** POST {base}/my-data {deviceId, action: "export" | "delete"}: a visitor's own data, keyed by the random device id. */
async function myData(request, b, cfg) {
  const r = await readJson(request, 4096);
  if (r.error) return err(r.status, r.error);
  const dev = r.doc.deviceId;
  if (!idOk(dev) || dev.length < 16) return err(400, "deviceId missing");
  if (r.doc.action === "delete") return json({ ok: true, ...(await eraseDevice(b, dev)) });
  const s = await b.db.prepare("SELECT id, app, build, country, device, doc, created_at, updated_at FROM fr_sessions WHERE device_id = ?1 ORDER BY created_at DESC LIMIT 500").bind(dev).all();
  const rep = await b.db.prepare("SELECT id, app, kind, build, path, text, doc, created_at FROM fr_reports WHERE device_id = ?1 ORDER BY created_at DESC LIMIT 500").bind(dev).all();
  const parse = (x) => { try { return JSON.parse(x); } catch { return null; } };
  return json({ ok: true, deviceId: dev, sessions: (s.results || []).map((x) => ({ ...x, doc: parse(x.doc) })), reports: (rep.results || []).map((x) => ({ ...x, doc: parse(x.doc) })) },
    200, { "content-disposition": "attachment; filename=\"my-data.json\"" });
}

export async function eraseDevice(b, dev) {
  const shots = await b.db.prepare("SELECT shot_key FROM fr_reports WHERE device_id = ?1 AND shot_key IS NOT NULL").bind(dev).all();
  await deleteShots(b, (shots.results || []).map((x) => x.shot_key));
  const ids = await b.db.prepare("SELECT id FROM fr_reports WHERE device_id = ?1").bind(dev).all();
  for (const { id } of ids.results || []) await b.db.prepare("DELETE FROM fr_events WHERE report_id = ?1").bind(id).run();
  const rr = await b.db.prepare("DELETE FROM fr_reports WHERE device_id = ?1").bind(dev).run();
  const ss = await b.db.prepare("DELETE FROM fr_sessions WHERE device_id = ?1").bind(dev).run();
  return { reports: rr.meta?.changes ?? 0, sessions: ss.meta?.changes ?? 0 };
}

/** POST {base}/agent/report (Bearer FR_AGENT_TOKEN): feedback from an AI agent or a bot. Cross-origin allowed (no cookies used). */
async function agentReport(request, env, b, cfg, hooks, ctx) {
  if (!(await safeEqual(bearer(request), typeof env.FR_AGENT_TOKEN === "string" ? env.FR_AGENT_TOKEN : ""))) return err(401, "unauthorised");
  const r = await readJson(request, cfg.limits.report);
  if (r.error) return err(r.status, r.error);
  const d = r.doc;
  const agent = /^[\w.-]{1,40}$/.test(d.agent || "") ? d.agent : "agent";
  const kind = AGENT_KINDS.has(d.kind) ? d.kind : "agent";
  const text = str(d.text, cfg.limits.text).trim();
  if (!text) return err(400, "text missing");
  let shotUrl = null;
  if (d.screenshot != null) {
    if (typeof d.screenshot !== "string" || !SHOT_RE.test(d.screenshot) || d.screenshot.length > cfg.limits.screenshot) return err(400, "bad screenshot");
    shotUrl = d.screenshot;
  }
  const id = clientId(d.id);
  if (await b.db.prepare("SELECT id FROM fr_reports WHERE id = ?1").bind(id).first()) return json({ ok: true, id, dup: true });
  const fingerprint = d.fingerprint ? await shortHash(`agent|${agent}|${str(d.fingerprint, 200)}`) : "";
  const doc = { context: { url: str(d.url, 500), selector: str(d.selector, 300), runId: str(d.runId, 100), severity: str(d.severity, 20) }, data: JSON.stringify(d.data ?? null).length <= 16384 ? d.data ?? null : { truncated: true } };
  const res = await storeReport(b, cfg, { id, app: cfg.app, kind, source: `agent:${agent}`, build: str(d.build, 64), path: str(d.path || (d.url ? pathOf(d.url) : ""), 300),
    sessionId: null, deviceId: "", cc: "", device: "", text, fingerprint, test: false, owner: false, threadHash: "", shotUrl, doc });
  if (!res.dup) await later(ctx, afterReport(env, b, cfg, hooks, { id: res.id, kind, source: `agent:${agent}`, text, build: d.build, at: res.at }));
  return json({ ok: true, id: res.id, dup: res.dup });
}

const pathOf = (u) => { try { return new URL(String(u), "https://x").pathname; } catch { return ""; } };

// ---- admin API (Bearer FR_ADMIN_TOKEN, or the ops page's Access login) ----
const parse = (x) => { try { return JSON.parse(x); } catch { return null; } };
export async function listReports(b, cfg, q = {}) {
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
  const { results } = await b.db.prepare(
    "SELECT r.id, r.app, r.kind, r.source, r.build, r.path, r.country, r.device, r.text, r.count, r.test, r.owner, r.created_at, r.updated_at, (r.shot IS NOT NULL OR r.shot_key IS NOT NULL) AS has_shot, " +
    "(SELECT e.stage FROM fr_events e WHERE e.report_id = r.id AND e.stage != '' AND e.by != 'reporter' ORDER BY e.id DESC LIMIT 1) AS stage, " +
    "(SELECT e.by FROM fr_events e WHERE e.report_id = r.id ORDER BY e.id DESC LIMIT 1) AS last_by " +
    "FROM fr_reports r WHERE (?1 = '' OR r.app = ?1) AND (?2 = '' OR r.kind = ?2) AND (?3 = '' OR r.source LIKE ?3) AND r.created_at >= ?4 AND (?5 = 1 OR r.test = 0) ORDER BY r.created_at DESC LIMIT ?6",
  ).bind(q.app === "all" ? "" : q.app || cfg.app, q.kind || "", q.source ? `${q.source}%` : "", q.since || "0", q.tests ? 1 : 0, limit).all();
  return (results || []).map((r) => ({ ...r, has_shot: !!r.has_shot, stage: STAGES.includes(r.stage) ? r.stage : "received", test: !!r.test, owner: !!r.owner }));
}
export async function getReport(b, id) {
  const r = await b.db.prepare("SELECT id, app, kind, source, build, path, session_id, device_id, country, device, text, fingerprint, count, test, owner, doc, created_at, updated_at, (shot IS NOT NULL OR shot_key IS NOT NULL) AS has_shot FROM fr_reports WHERE id = ?1").bind(id).first();
  if (!r) return null;
  return { ...r, doc: parse(r.doc), has_shot: !!r.has_shot, ...(await thread(b.db, id)) };
}

async function admin(request, env, b, cfg, sub, url) {
  const q = Object.fromEntries(url.searchParams);
  if (sub === "reports" && request.method === "GET") return json({ ok: true, reports: await listReports(b, cfg, q) });
  let m = /^reports\/([\w-]{4,64})$/.exec(sub);
  if (m && request.method === "GET") { const r = await getReport(b, m[1]); return r ? json({ ok: true, report: r }) : err(404, "not found"); }
  m = /^reports\/([\w-]{4,64})\/shot$/.exec(sub);
  if (m) { const row = await b.db.prepare("SELECT shot, shot_key FROM fr_reports WHERE id = ?1").bind(m[1]).first(); return (await getShot(b, row)) || err(404, "no screenshot"); }
  m = /^reports\/([\w-]{4,64})\/events$/.exec(sub);
  if (m && request.method === "POST") {
    if (!(await b.db.prepare("SELECT id FROM fr_reports WHERE id = ?1").bind(m[1]).first())) return err(404, "not found");
    const r = await readJson(request, 8192);
    if (r.error) return err(r.status, r.error);
    const by = /^(agent|owner|auto)(:[\w.-]{1,40})?$/.test(r.doc.by || "") ? r.doc.by : "agent";
    if (r.doc.stage && !STAGES.includes(r.doc.stage)) return err(400, `stage must be one of ${STAGES.join(", ")}`);
    await addEvent(b.db, m[1], { stage: r.doc.stage || "", text: str(r.doc.text, 2000), ref: str(r.doc.ref, 300), by });
    return json({ ok: true, ...(await thread(b.db, m[1])) });
  }
  if (sub === "erase" && request.method === "POST") {
    const r = await readJson(request, 4096);
    if (r.error) return err(r.status, r.error);
    if (!idOk(r.doc.deviceId)) return err(400, "deviceId missing");
    return json({ ok: true, ...(await eraseDevice(b, r.doc.deviceId)) });
  }
  return err(404, "not found");
}

/** Dispatches {base}/* API routes. Returns a Response, or null when the path is not one of ours. */
export async function apiRoute(request, env, ctx, b, cfg, hooks, sub, url, isAdmin) {
  const m = request.method;
  if (sub.startsWith("admin/") && m !== "GET" && !bearer(request) && !sameOrigin(request, url)) return err(403, "cross-origin request refused");
  if (sub.startsWith("admin/")) return (await isAdmin()) ? admin(request, env, b, cfg, sub.slice(6), url) : err(401, "unauthorised");
  if (sub === "agent/report") return m === "POST" ? agentReport(request, env, b, cfg, hooks, ctx) : err(405, "method not allowed");
  const th = /^reports\/([\w-]{4,64})\/thread$/.exec(sub);
  const writes = { report: postReport, tel: postTel };
  if (writes[sub] || th || sub === "my-data") {
    if (m !== "POST" && !(th && m === "GET")) return err(405, "method not allowed");
    if (m === "POST" && !sameOrigin(request, url)) return err(403, "cross-origin request refused");
    if (th) return threadRoute(request, env, b, cfg, ctx, th[1]);
    if (sub === "my-data") return myData(request, b, cfg);
    return writes[sub](request, env, b, cfg, hooks, ctx);
  }
  return null;
}
