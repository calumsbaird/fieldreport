// The /fr/* routes: reports, telemetry, threads, the visitor's own data, agent reports and the admin API.
import { allowed, optIns, reportAllow, background, DETAILS, CLIENT_KINDS } from "../config.js";
import { json, err, str, num, idOk, keyOk, nowIso, sameOrigin, readJson, sha256Hex, safeEqual, bearer, cookie, later, deviceClass, isTest, country, shortHash } from "./http.js";
import { putShot, putSnapshot, getShot, thread, addEvent, STAGES, deleteShots } from "./store.js";
import { notify } from "./notify.js";
import { healthOnTel } from "./health.js";
import { hourly, daily, storageFits, personCheck } from "./guard.js";

const SHOT_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const PEOPLE = new Set(["bug", "feature", "feedback", "survey", "edit", "comment"]);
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
    optIn: optIns(cfg, cc, consented(request)),
    owner: false, // set by isOwner (async)
  };
}

/** The token the owner cookie must carry when a secret is set: SHA-256 of a label and the secret. */
export const ownerToken = (secret) => sha256Hex(`fieldreport-owner|${secret}`);

/** Whether this request comes from one of the owner's devices: hooks.owner, else the owner cookie (token when a secret is set). */
export async function isOwner(cfg, request, env, hooks = {}) {
  if (hooks.owner) { try { return !!(await hooks.owner(request, env)); } catch { return false; } }
  if (!cfg.owner.cookie) return false;
  const v = cookie(request, cfg.owner.cookie);
  if (!v) return false;
  const secret = env?.[cfg.owner.secretEnv];
  if (typeof secret === "string" && secret) return safeEqual(v, await ownerToken(secret));
  return v === "1";
}
/** The owner, proven: by hooks.owner or a cookie signed with the owner secret. A bare "1" cookie can be copied by anyone,
 *  so it marks the owner's rows but never lets a request past the guard. */
export async function isTrustedOwner(cfg, request, env, hooks = {}) {
  const signed = !!hooks.owner || (typeof env?.[cfg.owner.secretEnv] === "string" && !!env[cfg.owner.secretEnv]);
  return signed && (await isOwner(cfg, request, env, hooks));
}
const visitorOf = async (cfg, request, env, hooks) => {
  const v = visitor(cfg, request);
  v.owner = await isOwner(cfg, request, env, hooks);
  v.trusted = v.owner && (!!hooks.owner || (typeof env?.[cfg.owner.secretEnv] === "string" && !!env[cfg.owner.secretEnv]));
  return v;
};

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

/** The pages of this visit (visit category): entry, referrer host, and each page with when and how far down. */
function visitOf(v) {
  if (!v || typeof v !== "object") return undefined;
  const pages = Array.isArray(v.pages) ? v.pages.slice(-30).filter((x) => x && typeof x === "object").map((x) => ({ path: str(x.path, 300), s: num(x.s), depth: num(x.depth) })) : [];
  return { entry: str(v.entry, 300), referrer: str(v.referrer, 100).replace(/[^\w.:-]/g, ""), pages };
}

/** Load timing (config.timing): the load's phases, Server-Timing entries and the slowest files. Numbers and paths only. */
export function timingOf(t, max = 8) {
  if (!t || typeof t !== "object") return undefined;
  const out = { nav: numsOnly(t.nav, 30) };
  if (Array.isArray(t.server)) out.server = t.server.slice(0, 12).filter((x) => x && typeof x === "object").map((x) => ({ name: str(x.name, 40), ms: num(x.ms), desc: str(x.desc, 80) }));
  const r = t.resources;
  if (r && typeof r === "object") {
    out.resources = { n: num(r.n), kb: num(r.kb), byType: numsOnly(r.byType, 12) };
    if (Array.isArray(r.slow)) out.resources.slow = r.slow.slice(0, Math.min(max, 30)).filter((x) => x && typeof x === "object")
      .map((x) => ({ path: str(x.path, 160).replace(/[?#].*$/, ""), type: str(x.type, 20), ms: num(x.ms), start: num(x.start), kb: num(x.kb), cached: x.cached === true }));
  }
  return out;
}

/** A suggested edit: the text before and after, the block it sits in and the nearest heading. */
function editOf(e, max) {
  if (!e || typeof e !== "object") return undefined;
  return { before: str(e.before, max), after: str(e.after, max), context: str(e.context, 1500), heading: str(e.heading, 200), anchor: str(e.anchor, 100) };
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
    if (cfg?.timing?.enabled) keep.timing = timingOf(ctx.timing, cfg.timing.resources);
  }
  if (allow.perf && ctx.spans && typeof ctx.spans === "object") keep.spans = Object.fromEntries(Object.entries(ctx.spans).slice(0, 50).map(([k, v]) => [str(k, 40), numsOnly(v)]));
  if (allow.perf) keep.gpu = numsOnly(ctx.gpu, 50);
  if (allow.state && d.state !== undefined) out.state = JSON.stringify(d.state).length <= 16384 ? d.state : { truncated: true };
  if (allow.state && d.plugins && typeof d.plugins === "object") {
    // plugin context is app state: allowed with `state`. Each plugin's part is capped.
    out.plugins = Object.fromEntries(Object.entries(d.plugins).slice(0, 20).map(([k, v]) => [k.slice(0, 40), JSON.stringify(v ?? null).length <= 4096 ? v : { truncated: true }]));
  }
  if (allow.visit && d.visit) out.visit = visitOf(d.visit);
  if ((d.kind === "edit" || d.kind === "comment") && d.edit) out.edit = editOf(d.edit, cfg?.edits?.maxChars || 2000);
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

async function storeReport(b, cfg, { snapshot = null, id, app, kind, source, build, path, sessionId, deviceId, cc, device, text, fingerprint, test, owner, threadHash, shotUrl, doc }) {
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
  const snapKey = snapshot ? await putSnapshot(b, app, id, snapshot) : null;
  await b.db.prepare(
    "INSERT INTO fr_reports (id, app, kind, source, build, path, session_id, device_id, country, device, text, fingerprint, count, test, owner, thread_hash, shot, shot_key, doc, created_at, updated_at, snap_key) " +
    "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?19, ?20)",
  ).bind(id, app, kind, source, str(build, 64), str(path, 300), sessionId || null, deviceId || "", cc || "", device || "", str(text, cfg.limits.text), fingerprint || "",
    test ? 1 : 0, owner ? 1 : 0, threadHash || "", s.shot, s.shot_key, JSON.stringify(doc), at, snapKey).run();
  return { id, dup: false, at };
}

/** POST {base}/report: a report from the page (bug, feature, feedback, survey, crash). */
async function postReport(request, env, b, cfg, hooks, ctx) {
  const v = await visitorOf(cfg, request, env, hooks);
  const limited = await hourly(b, cfg, env, request, "report", v.trusted);
  if (limited) return limited;
  const r = await readJson(request, cfg.limits.report + (cfg.snapshot.enabled ? cfg.snapshot.maxBytes : 0));
  if (r.error) return err(r.status, r.error);
  const d = r.doc;
  const kind = CLIENT_KINDS.has(d.kind) ? d.kind : "bug";
  if (kind === "crash" ? !v.allow.crashes : !v.allow.reports) return json({ ok: true, stored: false, reason: "not collected by this site's policy" });
  if (PEOPLE.has(kind)) { const no = await personCheck(cfg, env, request, d, v.trusted, hooks.fetch); if (no) return no; }
  // what this report may carry: the site's mode per detail, and the boxes the reader ticked
  const picked = Array.isArray(d.details) ? d.details.filter((k) => DETAILS.includes(k)) : [];
  const allow = reportAllow(v.allow, v.optIn, picked, PEOPLE.has(kind));
  let shotUrl = null;
  if (d.screenshot != null && (kind === "crash" ? allow.screenshot === "auto" : allow.screenshot)) {
    if (typeof d.screenshot !== "string" || !SHOT_RE.test(d.screenshot)) return err(400, "screenshot must be an image data URL");
    if (d.screenshot.length > cfg.limits.screenshot) return err(413, "screenshot too large");
    shotUrl = d.screenshot;
  }
  // a copy of the page (config.snapshot): same consent as a screenshot, people's reports only, R2 only
  let snapshot = null;
  if (d.snapshot != null && cfg.snapshot.enabled && PEOPLE.has(kind) && allow.screenshot && b.bucket) {
    if (typeof d.snapshot !== "string" || !/^<!doctype html>/i.test(d.snapshot)) return err(400, "snapshot must be an HTML document");
    if (d.snapshot.length > cfg.snapshot.maxBytes) return err(413, "snapshot too large");
    snapshot = d.snapshot;
  }
  const text = str(d.text, cfg.limits.text).trim();
  if (PEOPLE.has(kind) && !text && d.rating == null) return err(400, "text missing");
  if (kind === "edit") {
    if (!cfg.edits.enabled) return err(400, "suggested edits are off on this site");
    const e = d.edit;
    if (!e || typeof e.before !== "string" || typeof e.after !== "string" || !e.before.trim() || e.before === e.after) return err(400, "edit needs the text before and after");
    if (e.before.length > cfg.edits.maxChars || e.after.length > cfg.edits.maxChars) return err(413, "edit too long");
  }
  if (kind === "comment") {
    // a comment on selected text (config.edits): the quote travels as edit.before, unchanged
    if (!cfg.edits.enabled) return err(400, "comments on text are off on this site");
    const e = d.edit;
    if (!e || typeof e.before !== "string" || !e.before.trim()) return err(400, "comment needs the selected text");
    if (e.before.length > cfg.edits.maxChars) return err(413, "selection too long");
    d.edit = { ...e, after: e.before };
  }
  const id = clientId(d.id);
  const exists = await b.db.prepare("SELECT id FROM fr_reports WHERE id = ?1").bind(id).first();
  if (exists) return json({ ok: true, id, dup: true }); // a retried send
  const capped = await daily(b, cfg, kind, v.trusted);
  if (capped) return capped;
  // over today's storage cap, the report is kept without its images
  const dropped = (shotUrl || snapshot) && !(await storageFits(b, cfg, (shotUrl?.length || 0) * 0.75 + (snapshot?.length || 0), v.trusted));
  if (dropped) { shotUrl = null; snapshot = null; }
  const build = str(d.build, 64);
  const fingerprint = kind === "crash" ? await crashFingerprint(build, text, d.stack) : "";
  const threadHash = PEOPLE.has(kind) && keyOk(d.threadKey) ? await sha256Hex(d.threadKey) : "";
  const doc = filterDoc(d, allow, cfg);
  if (picked.length) doc.details = picked;
  if (dropped) doc.dropped = "screenshot and page copy: over today's storage cap";
  if (hooks.visit) {
    // the site's own analytics for this visit (G9): any small JSON the hook returns, stored with the report
    try { const a = await hooks.visit(request, env, { app: cfg.app, kind, path: str(d.path, 300) }); if (a != null) doc.analytics = JSON.stringify(a).length <= 8192 ? a : { truncated: true }; } catch { /* a hook never fails a report */ }
  }
  const test = isTest(v.ua, d.context?.env?.webdriver);
  if (snapshot) doc.snapshot = { viewport: numArr(d.context?.view?.viewport, 2), scroll: numArr(d.context?.view?.scroll, 2), bytes: snapshot.length };
  const res = await storeReport(b, cfg, {
    snapshot,
    id, app: cfg.app, kind, source: "web", build, path: str(d.path, 300), sessionId: idOk(d.sessionId) ? d.sessionId : null,
    deviceId: allow.device && idOk(d.deviceId) ? d.deviceId : "", cc: v.country, device: v.device, text, fingerprint, test, owner: v.owner, threadHash, shotUrl, doc,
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
  const v = await visitorOf(cfg, request, env, hooks);
  if (!background(v.allow.telemetry)) return json({ ok: true, stored: false }); // "report"/"on"/"off": only with a report
  const limited = await hourly(b, cfg, env, request, "tel", v.trusted);
  if (limited) return limited;
  const r = await readJson(request, cfg.limits.body);
  if (r.error) return err(r.status, r.error);
  const d = r.doc;
  if (!idOk(d.sessionId)) return err(400, "sessionId missing or malformed");
  const at = nowIso();
  const doc = filterDoc(d, reportAllow(v.allow, [], [], false), cfg);
  doc.stages = Array.isArray(d.stages) ? d.stages.slice(0, 50).filter(Array.isArray).map(([n, ms]) => [str(n, 40), num(ms)]) : undefined;
  doc.visibleS = num(d.visibleS);
  doc.path = str(d.path, 300);
  const errors = Array.isArray(d.context?.errors) ? Math.min(Number(d.errorCount) || d.context.errors.length, 1e6) : 0;
  const test = isTest(v.ua, d.context?.env?.webdriver);
  await b.db.prepare(
    "INSERT INTO fr_sessions (id, app, build, device_id, country, device, errors, crashes, test, owner, doc, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12) " +
    "ON CONFLICT(id) DO UPDATE SET build = ?3, errors = MAX(errors, ?7), crashes = MAX(crashes, ?8), test = MAX(test, ?9), owner = MAX(owner, ?10), doc = ?11, updated_at = ?12 WHERE app = ?2",
  ).bind(d.sessionId, cfg.app, str(d.build, 64), background(v.allow.device) && idOk(d.deviceId) ? d.deviceId : "", v.country, v.device, errors, Math.min(Number(d.crashReports) || 0, 1000),
    test ? 1 : 0, v.owner ? 1 : 0, JSON.stringify(doc), at).run();
  if (!test && !v.owner) await later(ctx, healthOnTel(env, b, cfg, hooks, d, { country: v.country, device: v.device }));
  return json({ ok: true });
}

/**
 * POST {base}/read: reading depth for one page view, as increments since the page's last send (reading category).
 * { path, first, depth, ms, sections: [{ key, label, ord, ms, reached }] }. Summed into fr_reading; no per-visitor row.
 */
async function postRead(request, env, b, cfg, hooks) {
  const v = await visitorOf(cfg, request, env, hooks);
  if (!v.allow.reading) return json({ ok: true, stored: false });
  const limited = await hourly(b, cfg, env, request, "read", v.trusted);
  if (limited) return limited;
  const r = await readJson(request, 16 * 1024);
  if (r.error) return err(r.status, r.error);
  const d = r.doc;
  if (v.owner || isTest(v.ua, d.webdriver)) return json({ ok: true, stored: false });
  const path = str(d.path, 300);
  if (!path.startsWith("/")) return err(400, "path missing");
  const clampN = (x, hi) => Math.max(0, Math.min(hi, Math.round(Number(x) || 0)));
  const day = nowIso().slice(0, 10), first = d.first === true ? 1 : 0;
  const up = "INSERT INTO fr_reading (app, day, path, section, label, ord, views, reached, depth, ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) " +
    "ON CONFLICT(app, day, path, section) DO UPDATE SET label = ?5, ord = ?6, views = views + ?7, reached = reached + ?8, depth = depth + ?9, ms = ms + ?10";
  const stmts = [b.db.prepare(up).bind(cfg.app, day, path, "", "", 0, first, 0, clampN(d.depth, 100), clampN(d.ms, 36e5))];
  for (const x of (Array.isArray(d.sections) ? d.sections : []).slice(0, 60)) {
    if (!x || typeof x !== "object" || typeof x.key !== "string" || !/^[\w-]{1,60}$/.test(x.key)) continue;
    stmts.push(b.db.prepare(up).bind(cfg.app, day, path, x.key, str(x.label, 80), clampN(x.ord, 999), first, x.reached ? 1 : 0, 0, clampN(x.ms, 36e5)));
  }
  await b.db.batch(stmts);
  return json({ ok: true });
}

/** GET/POST {base}/reports/<id>/thread: the reporting device (X-Thread-Key) reads its thread and replies. */
async function threadRoute(request, env, b, cfg, ctx, id, hooks = {}) {
  const row = idOk(id) ? await b.db.prepare("SELECT id, kind, text, created_at, thread_hash FROM fr_reports WHERE id = ?1 AND app = ?2").bind(id, cfg.app).first() : null;
  const key = request.headers.get("x-thread-key") || "";
  if (!row || !row.thread_hash || !keyOk(key) || !(await safeEqual(await sha256Hex(key), row.thread_hash))) return err(404, "not found");
  if (request.method === "POST") {
    const limited = await hourly(b, cfg, env, request, "thread", await isTrustedOwner(cfg, request, env, hooks));
    if (limited) return limited;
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
  const shots = await b.db.prepare("SELECT shot_key, snap_key FROM fr_reports WHERE device_id = ?1 AND (shot_key IS NOT NULL OR snap_key IS NOT NULL)").bind(dev).all();
  await deleteShots(b, (shots.results || []).flatMap((x) => [x.shot_key, x.snap_key]).filter(Boolean));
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
/** q.app: one app, "all" = every app, else this config's app; q.apps (an array) limits it to those apps. */
export async function listReports(b, cfg, q = {}) {
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
  const app = q.app === "all" ? "" : q.app || (q.apps ? "" : cfg.app);
  const apps = Array.isArray(q.apps) && q.apps.length ? q.apps : null;
  const { results } = await b.db.prepare(
    "SELECT r.id, r.app, r.kind, r.source, r.build, r.path, r.country, r.device, r.text, r.count, r.test, r.owner, r.created_at, r.updated_at, (r.shot IS NOT NULL OR r.shot_key IS NOT NULL) AS has_shot, (r.snap_key IS NOT NULL) AS has_snapshot, " +
    "(SELECT e.stage FROM fr_events e WHERE e.report_id = r.id AND e.stage != '' AND e.by != 'reporter' ORDER BY e.id DESC LIMIT 1) AS stage, " +
    "(SELECT e.by FROM fr_events e WHERE e.report_id = r.id ORDER BY e.id DESC LIMIT 1) AS last_by " +
    "FROM fr_reports r WHERE (?1 = '' OR r.app = ?1) AND (?2 = '' OR r.kind = ?2) AND (?3 = '' OR r.source LIKE ?3) AND r.created_at >= ?4 AND (?5 = 1 OR r.test = 0)" +
    (apps ? ` AND r.app IN (${apps.map((_, i) => `?${i + 7}`).join(",")})` : "") + " ORDER BY r.created_at DESC LIMIT ?6",
  ).bind(app, q.kind || "", q.source ? `${q.source}%` : "", q.since || "0", q.tests ? 1 : 0, limit, ...(apps || [])).all();
  return (results || []).map((r) => ({ ...r, has_shot: !!r.has_shot, has_snapshot: !!r.has_snapshot, stage: STAGES.includes(r.stage) ? r.stage : "received", test: !!r.test, owner: !!r.owner }));
}
export async function getReport(b, id) {
  const r = await b.db.prepare("SELECT id, app, kind, source, build, path, session_id, device_id, country, device, text, fingerprint, count, test, owner, doc, created_at, updated_at, (shot IS NOT NULL OR shot_key IS NOT NULL) AS has_shot, (snap_key IS NOT NULL) AS has_snapshot FROM fr_reports WHERE id = ?1").bind(id).first();
  if (!r) return null;
  return { ...r, doc: parse(r.doc), has_shot: !!r.has_shot, has_snapshot: !!r.has_snapshot, ...(await thread(b.db, id)) };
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
  const writes = { report: postReport, tel: postTel, read: postRead };
  if (writes[sub] || th || sub === "my-data") {
    if (m !== "POST" && !(th && m === "GET")) return err(405, "method not allowed");
    if (m === "POST" && !sameOrigin(request, url)) return err(403, "cross-origin request refused");
    if (th) return threadRoute(request, env, b, cfg, ctx, th[1], hooks);
    if (sub === "my-data") return (await hourly(b, cfg, env, request, "myData", await isTrustedOwner(cfg, request, env, hooks))) || myData(request, b, cfg);
    return writes[sub](request, env, b, cfg, hooks, ctx);
  }
  return null;
}
