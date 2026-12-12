// fieldreport browser client: feedback button and dialog, suggested edits, crash capture, visit telemetry, reading depth,
// perf spans, consent banner and the reporter's threads. One dependency-free ES module (no imports), so the Worker can also serve it at {base}/client.js.
//
//   import { init } from "fieldreport/client";          // or: const { init } = await import("/fr/client.js");
//   const fr = init({ build: "abc123", getState: () => ({ view }) });
//   fr.open();                       // open the dialog from your own UI
//   fr.span("physics", () => step()); fr.time("render", ms);   // per-subsystem timings (perf category)
//   fr.ready(); fr.mark("tiles");    // load stages
//   fr.suggestEdit();                // the edit dialog for the current selection (config.edits)
//
// What is collected is decided by the site's config on the server ({base}/config.json, resolved for this visitor's region
// and consent). This module never sends a category the server did not allow, and the server drops it anyway.

const VERSION = 1;
const MAX_ERRORS = 20, MAX_CRASHES = 5, LONG_TASK_MS = 1000, MAX_STALL_MS = 60000, RESTORE_WAIT_MS = 5000, SHOT_MAX_W = 1280, SPAN_SAMPLES = 300;
const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const now = () => Math.round(performance.now());
const safe = (f, d) => { try { return f(); } catch { return d; } };
const clip = (v, n) => String(v ?? "").slice(0, n);
const store = { get: (k) => safe(() => JSON.parse(localStorage.getItem(k) || "null"), null), set: (k, v) => safe(() => localStorage.setItem(k, JSON.stringify(v)), null) };
const tab = { get: (k) => safe(() => JSON.parse(sessionStorage.getItem(k) || "null"), null), set: (k, v) => safe(() => sessionStorage.setItem(k, JSON.stringify(v)), null) };
const slug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

/**
 * A copy of the page as the reader sees it, for a report (config.snapshot): the live DOM serialised with scripts, event
 * handlers, form entries, iframes, fieldreport's own UI and [data-fr-private] elements removed. A <base> keeps the site's
 * styles and images loading, and #fr-view marks where the reader had scrolled to. Returns "" when over maxBytes.
 */
export function pageSnapshot(doc = document, { maxBytes = 2 * 1024 * 1024, scrollY: sy = 0, href = doc.location?.href || "" } = {}) {
  const root = doc.documentElement.cloneNode(true);
  // canvases don't clone their pixels: swap each for its image where the browser allows it
  const live = [...doc.querySelectorAll("canvas")], copies = [...root.querySelectorAll("canvas")];
  copies.forEach((c, i) => { const url = safe(() => live[i].toDataURL("image/jpeg", 0.6), ""); if (url && url.length < 300000) { const img = doc.createElement("img"); img.src = url; img.setAttribute("style", c.getAttribute("style") || ""); img.width = live[i].clientWidth || live[i].width; c.replaceWith(img); } });
  root.querySelectorAll("script, noscript, iframe, object, embed, template, .fr-root, [data-fr-private], link[rel=preload], link[rel=modulepreload], link[rel=prefetch], base").forEach((n) => n.remove());
  for (const n of root.querySelectorAll("*")) {
    for (const a of [...n.attributes]) if (/^on/i.test(a.name) || (/^(href|src|action|formaction|xlink:href)$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) n.removeAttribute(a.name);
    if (n.tagName === "INPUT") { const t = (n.getAttribute("type") || "text").toLowerCase(); if (!["submit", "button", "reset", "image"].includes(t)) n.removeAttribute("value"); n.removeAttribute("checked"); }
    else if (n.tagName === "TEXTAREA") n.textContent = "";
    else if (n.tagName === "OPTION") n.removeAttribute("selected");
  }
  const head = root.querySelector("head") || root.insertBefore(doc.createElement("head"), root.firstChild);
  const base = doc.createElement("base"); base.href = href; head.insertBefore(base, head.firstChild);
  const body = root.querySelector("body");
  if (body) { const mark = doc.createElement("div"); mark.id = "fr-view"; mark.setAttribute("style", `position:absolute;left:0;top:${Math.max(0, Math.round(sy))}px;width:1px;height:1px`); body.appendChild(mark); }
  const html = "<!doctype html>\n" + root.outerHTML;
  return html.length <= maxBytes ? html : "";
}

/** Sections of a page for reading depth: one per heading matching `sel` inside `root`, plus "top" for what comes before. */
export function readingSections(root, sel) {
  const hs = [...root.querySelectorAll(sel)].filter((h) => !h.closest(".fr-root")).slice(0, 59);
  const used = new Set();
  return hs.map((h, i) => {
    let key = (/^[\w-]{1,60}$/.test(h.id) ? h.id : slug(h.textContent) || `s${i + 1}`).slice(0, 60);
    while (used.has(key)) key = `${key.slice(0, 55)}-${i}`;
    used.add(key);
    return { key, label: clip(h.textContent.trim().replace(/\s+/g, " "), 80), ord: i + 1, el: h };
  });
}

export const ICONS = {
  beetle: `<ellipse cx="12" cy="14" rx="4.6" ry="5.6"/><path d="M9.6 9.2a2.4 2.4 0 0 1 4.8 0"/><path d="M12 9.5v10"/><path d="M10.6 6.6 9.2 4.6M13.4 6.6l1.4-2"/><path d="M7.5 12.2 5 11M7.4 15.4H4.6M8.2 18.4 6.2 20M16.5 12.2 19 11M16.6 15.4h2.8M15.8 18.4l2 1.6"/>`,
  bubble: `<path d="M6.5 4.5h11a2.5 2.5 0 0 1 2.5 2.5v6.5a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 3.5V16a2.5 2.5 0 0 1-2-2.5V7a2.5 2.5 0 0 1 2-2.5z"/>`,
};
const svg = (icon, size = 20) => icon && icon.trim().startsWith("<svg") ? icon
  : `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[icon] || ICONS.beetle}</svg>`;
export const KIND_LABEL = { bug: "Bug", feature: "Idea", feedback: "Feedback", survey: "Survey" };
export const KIND_PROMPT = { bug: "What went wrong?", feature: "What would you like to see?", feedback: "What's on your mind?", survey: "Your answer" };
export const STAGE_LABEL = { received: "Received", backlog: "In the backlog", working: "Being worked on", pr: "Fix in review", shipped: "Fixed", reopened: "Reopened", closed: "Closed" };

/** A frame gap is a stall only if the page stayed visible since the previous frame and the gap is 1-60 s. */
export function frameGapIsStall(dt, lastFrame, lastHiddenAt) { return dt >= LONG_TASK_MS && dt <= MAX_STALL_MS && !(lastHiddenAt >= lastFrame); }

/** Quantiles of a list of numbers: { n, p50, p95, max } (ms, rounded to 0.1). */
export function quantiles(a) {
  if (!a.length) return { n: 0 };
  const s = [...a].sort((x, y) => x - y), q = (p) => Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))] * 10) / 10;
  return { n: a.length, p50: q(0.5), p95: q(0.95), max: Math.round(s[s.length - 1] * 10) / 10 };
}

/** This device's reports and their threads ({base}/reports/<id>/thread with the X-Thread-Key the device keeps). */
export function createThreads({ base = "/fr", fetch: f = (...a) => fetch(...a) } = {}) {
  const KEY = "fr.reports";
  const list = () => { const v = store.get(KEY); return Array.isArray(v) ? v : []; };
  return {
    newKey() { const b = new Uint8Array(16); crypto.getRandomValues(b); return [...b].map((x) => x.toString(16).padStart(2, "0")).join(""); },
    remember(id, key, text, kind) { store.set(KEY, [{ id, key, text: clip(text, 140), kind, at: new Date().toISOString() }, ...list().filter((r) => r.id !== id)].slice(0, 30)); },
    list,
    async load(r) { try { const res = await f(`${base}/reports/${encodeURIComponent(r.id)}/thread`, { headers: { "x-thread-key": r.key }, cache: "no-store" }); return res.ok ? await res.json() : null; } catch { return null; } },
    async reply(r, text, reopen = false) {
      try { const res = await f(`${base}/reports/${encodeURIComponent(r.id)}/thread`, { method: "POST", headers: { "content-type": "application/json", "x-thread-key": r.key }, body: JSON.stringify({ text: clip(text, 2000), reopen }) }); return res.ok ? await res.json() : null; } catch { return null; }
    },
  };
}

/**
 * @param {object} [o]
 * @param {string} [o.base="/fr"]  the Worker's route prefix
 * @param {string} [o.build]       build id sent with everything (default: the Worker's version, from config.json)
 * @param {() => any} [o.getState] small JSON snapshot attached to reports (state category)
 * @param {() => any} [o.screenshot]  data URL, canvas or image (default: the largest canvas; on pages without one, no screenshot)
 * @param {Array} [o.plugins]      [{ name, context?(), screenshot?(), onCrash?(cause, message), setup?(api) }]
 * @param {object} [o.ui]          overrides of the config's ui (button, position, theme, icon, label, kinds, shortcut, title, accent)
 * @param {boolean} [o.manualReady] call ready() yourself (else the load event marks ready)
 * @param {object} [o.config]      the client config itself (skips the config.json fetch; tests and static sites)
 */
export function init(o = {}) {
  if (window.__fieldreport) return window.__fieldreport;
  const base = o.base || "/fr";
  const web = /^https?:$/.test(location.protocol);
  const plugins = Array.isArray(o.plugins) ? o.plugins : [];
  const sessionId = rid();
  let cfg = null;
  const cfgP = (o.config ? Promise.resolve(o.config) : fetch(`${base}/config.json`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null))
    .then((c) => { cfg = c || { allow: {}, consent: { ask: [] }, ui: {}, limits: { text: 4000, screenshot: 1e6 } }; return cfg; });
  const allow = (k) => !!cfg?.allow?.[k];
  // details (config DETAILS): mode per category; bg = collected without a report; may = can ride on a report at all
  const mode = (k) => cfg?.allow?.[k] ?? false;
  const bg = (k) => [true, "always", "auto"].includes(mode(k)) && k !== "screenshot";
  const may = (k) => allow(k) || !!cfg?.optIn?.includes(k);
  const ticks = (k) => ["on", "off", "ask"].includes(mode(k)) || (!allow(k) && may(k)); // a box the reader ticks
  const rides = (k, picked) => (ticks(k) ? picked.includes(k) : allow(k)); // goes with this report
  const ui = () => ({ button: true, position: "bottom-right", theme: "auto", icon: "beetle", label: "", kinds: ["bug"], shortcut: "", title: "Send feedback", accent: "", ...(cfg?.ui || {}), ...(o.ui || {}) });
  const build = () => clip(o.build || cfg?.build || "", 64);
  const deviceId = (forReport = false) => {
    if (!(forReport ? may("device") : bg("device"))) return "";
    const v = store.get("fr.dev");
    if (v && typeof v.id === "string" && /^[\w-]{16,64}$/.test(v.id)) return v.id;
    const b = new Uint8Array(12); crypto.getRandomValues(b);
    const id = "d" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    store.set("fr.dev", { id, firstSeen: new Date().toISOString() });
    return id;
  };
  const threads = createThreads({ base });
  const rec = {
    errors: [], errorCount: 0, crashes: 0, longTasks: { count: 0, maxMs: 0 }, load: {}, stages: [], fps: { p50: 0, p5: 0, lowS: 0, samples: 0 },
    memory: { deviceGB: navigator.deviceMemory ?? null, cores: navigator.hardwareConcurrency ?? null, heapMB: null, heapPeakMB: null }, vitals: {}, visibleS: 0,
  };
  const spans = new Map();
  const frames = [];
  let visibleSince = document.visibilityState === "visible" ? performance.now() : -1;
  let lastTarget = null;

  // ---- context ----
  const describe = (el) => {
    if (!(el instanceof Element)) return null;
    const r = el.getBoundingClientRect();
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 3).join(".") : "";
    return { tag: el.tagName.toLowerCase(), id: clip(el.id, 60), cls: clip(cls, 80), rect: [r.left, r.top, r.width, r.height].map(Math.round) };
  };
  const onTap = (e) => { if (!e.target?.closest?.(".fr-root")) lastTarget = { ...describe(e.target), x: Math.round(e.clientX), y: Math.round(e.clientY), t: now() }; };
  document.addEventListener("pointerdown", onTap, true);
  function summarise() {
    if (frames.length >= 30) { const q = quantiles(frames); rec.fps = { ...rec.fps, p50: Math.round(1000 / q.p50), p5: Math.round(1000 / q.p95), samples: rec.fps.samples + frames.length }; }
    const m = performance.memory; if (m) { const mb = Math.round(m.usedJSHeapSize / 1048576); rec.memory.heapMB = mb; rec.memory.heapPeakMB = Math.max(rec.memory.heapPeakMB || 0, mb); }
    if (visibleSince >= 0) { rec.visibleS += (performance.now() - visibleSince) / 1000; visibleSince = performance.now(); }
    const n = safe(() => performance.getEntriesByType("navigation")[0], null);
    if (n) { if (n.responseStart > 0) rec.load.ttfbMs = Math.round(n.responseStart); if (n.domContentLoadedEventEnd > 0) rec.load.domMs = Math.round(n.domContentLoadedEventEnd); if (n.loadEventEnd > 0) rec.load.loadMs = Math.round(n.loadEventEnd); }
  }
  /** Load timing (config.timing): the load's phases, Server-Timing entries and the slowest files, paths only. */
  function timingInfo() {
    const n = safe(() => performance.getEntriesByType("navigation")[0], null);
    const d = (a, b) => (a > 0 && b >= a ? Math.round(b - a) : 0);
    const out = {};
    if (n) {
      out.nav = {
        redirectMs: d(n.redirectStart, n.redirectEnd), dnsMs: d(n.domainLookupStart, n.domainLookupEnd), connectMs: d(n.connectStart, n.connectEnd),
        tlsMs: n.secureConnectionStart > 0 ? d(n.secureConnectionStart, n.connectEnd) : 0, waitMs: d(n.requestStart, n.responseStart),
        downloadMs: d(n.responseStart, n.responseEnd), ttfbMs: Math.round(n.responseStart || 0), domInteractiveMs: Math.round(n.domInteractive || 0),
        domMs: Math.round(n.domContentLoadedEventEnd || 0), loadMs: Math.round(n.loadEventEnd || 0), workerMs: d(n.workerStart, n.fetchStart),
        transferKB: Math.round((n.transferSize || 0) / 102.4) / 10, htmlKB: Math.round((n.decodedBodySize || 0) / 102.4) / 10,
        reload: n.type === "reload" ? 1 : 0, backForward: n.type === "back_forward" ? 1 : 0,
      };
      const fcp = safe(() => performance.getEntriesByName("first-contentful-paint")[0], null);
      if (fcp) out.nav.fcpMs = Math.round(fcp.startTime);
      if (rec.vitals.lcpMs) out.nav.lcpMs = rec.vitals.lcpMs;
      out.server = (n.serverTiming || []).slice(0, 12).map((x) => ({ name: clip(x.name, 40), ms: Math.round(x.duration * 10) / 10, desc: clip(x.description, 80) }));
    }
    const res = safe(() => performance.getEntriesByType("resource"), []).filter((r) => !/\/fr\/(tel|report|read)\b/.test(r.name));
    const byType = {};
    let kb = 0;
    for (const r of res) { byType[clip(r.initiatorType || "other", 20)] = (byType[r.initiatorType || "other"] || 0) + 1; kb += (r.transferSize || 0) / 1024; }
    const where = (u) => safe(() => { const x = new URL(u, location.href); return x.origin === location.origin ? x.pathname : x.host + x.pathname; }, "");
    const slow = [...res].sort((a, b) => b.duration - a.duration).slice(0, cfg.timing.resources)
      .map((r) => ({ path: clip(where(r.name), 160), type: clip(r.initiatorType, 20), ms: Math.round(r.duration), start: Math.round(r.startTime), kb: Math.round((r.transferSize || 0) / 102.4) / 10, cached: !r.transferSize && r.decodedBodySize > 0 }));
    out.resources = { n: res.length, kb: Math.round(kb), byType, slow };
    return out;
  }
  function context() {
    summarise();
    const c = {
      view: { path: location.pathname, scroll: [Math.round(scrollX), Math.round(scrollY)], viewport: [innerWidth, innerHeight], target: allow("reading") ? lastTarget : undefined },
      errors: rec.errors.slice(-5), load: rec.load, screen: [screen.width, screen.height, devicePixelRatio || 1],
      env: { webdriver: !!navigator.webdriver, lang: navigator.language, theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" },
      fps: { ...rec.fps, lowS: Math.round(rec.fps.lowS) }, memory: { ...rec.memory }, longTasks: { ...rec.longTasks }, vitals: { ...rec.vitals },
    };
    if (may("perf")) c.spans = Object.fromEntries([...spans].map(([k, v]) => [k, quantiles(v)]));
    if (cfg?.timing && may("telemetry")) c.timing = safe(timingInfo, undefined);
    return c;
  }
  const state = () => (may("state") ? safe(() => o.getState?.() ?? null, null) : undefined);
  const pluginContext = () => {
    if (!may("state")) return undefined;
    const out = {};
    for (const p of plugins) if (p.context) out[p.name] = safe(() => p.context(), null);
    return Object.keys(out).length ? out : undefined;
  };

  // ---- transport ----
  let lastError = ""; // the server's reason when it refused a send (a limit, a failed check), shown in the dialog
  async function send(path, doc, beacon) {
    if (!web) { (window.__fieldreportLocal ||= []).push({ path, doc }); return true; }
    const body = JSON.stringify(doc);
    if (beacon) { try { if (navigator.sendBeacon?.(`${base}${path}`, new Blob([body], { type: "text/plain;charset=UTF-8" }))) return true; } catch { /* fetch below */ } }
    try { const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: body.length < 60000 }); if (r.ok) { lastError = ""; return await r.json().catch(() => ({ ok: true })); } lastError = r.status === 429 || r.status === 403 ? clip((await r.json().catch(() => ({})))?.error, 200) : ""; return false; } catch { lastError = ""; return false; }
  }
  function telDoc() { return { v: VERSION, sessionId, deviceId: deviceId(), build: build(), path: location.pathname, stages: rec.stages, visibleS: Math.round(rec.visibleS), errorCount: rec.errorCount, crashReports: rec.crashes, context: context() }; }
  async function flushTel(beacon) { await cfgP; if (bg("telemetry")) return send("/tel", telDoc(), beacon); return false; }

  // ---- frames, stalls, vitals ----
  let lastFrame = 0, lastHiddenAt = -1, lowRun = 0;
  const markHidden = () => { lastHiddenAt = performance.now(); };
  document.addEventListener("visibilitychange", markHidden); window.addEventListener("pagehide", markHidden); window.addEventListener("pageshow", markHidden);
  const supported = (t) => safe(() => PerformanceObserver.supportedEntryTypes.includes(t), false);
  const hasLongTask = supported("longtask");
  function tick(t) {
    if (lastFrame && document.visibilityState === "visible") {
      const dt = t - lastFrame;
      if (dt > 0 && dt < 1000) { frames.push(dt); if (frames.length > 1200) frames.shift(); lowRun = dt > 34 ? lowRun + dt : Math.max(0, lowRun - dt); if (lowRun > 1000) rec.fps.lowS += dt / 1000; }
      else if (!hasLongTask && frameGapIsStall(dt, lastFrame, lastHiddenAt) && performance.now() - visibleSince > 2000) longTask(dt, "frame gap");
    }
    lastFrame = t; raf = requestAnimationFrame(tick);
  }
  let raf = o.fps === false ? 0 : requestAnimationFrame(tick);
  const observers = [];
  const observe = (type, fn, opts = {}) => { if (!supported(type)) return; const ob = new PerformanceObserver((l) => l.getEntries().forEach(fn)); safe(() => ob.observe({ type, buffered: true, ...opts })); observers.push(ob); };
  observe("largest-contentful-paint", (e) => { rec.vitals.lcpMs = Math.round(e.startTime); });
  observe("layout-shift", (e) => { if (!e.hadRecentInput) rec.vitals.cls = Math.round(((rec.vitals.cls || 0) + e.value) * 1000) / 1000; });
  observe("event", (e) => { if (e.interactionId) rec.vitals.inpMs = Math.max(rec.vitals.inpMs || 0, Math.round(e.duration)); }, { durationThreshold: 40 });
  if (hasLongTask) observe("longtask", (e) => { if (e.duration >= LONG_TASK_MS && e.duration <= MAX_STALL_MS && document.visibilityState === "visible") longTask(e.duration, "longtask"); });

  // ---- crashes ----
  const seen = new Set();
  function errorEntry(message, stack) { rec.errorCount++; if (rec.errors.length < MAX_ERRORS) rec.errors.push({ message: clip(message, 500), stack: clip(stack, 2000), t: now() }); }
  async function crash(cause, message, stack, extra = {}) {
    const key = cause + ":" + clip(message, 200);
    if (seen.has(key) || rec.crashes >= MAX_CRASHES) return false;
    seen.add(key); rec.crashes++;
    for (const p of plugins) safe(() => p.onCrash?.(cause, message), null);
    await cfgP;
    if (!allow("crashes")) return false;
    const doc = { id: rid(), kind: "crash", cause, text: clip(`[${cause}] ${message}`, 4000), stack: clip(stack, 8000), build: build(), sessionId, deviceId: deviceId(), path: location.pathname, state: bg("state") ? state() : undefined, plugins: bg("state") ? pluginContext() : undefined, context: { ...context(), ...extra } };
    if (!bg("perf")) delete doc.context.spans;
    if (cfg.allow.screenshot === "auto") doc.screenshot = await takeShot().catch(() => null);
    return send("/report", doc, !doc.screenshot);
  }
  function longTask(ms, source) { rec.longTasks.count++; rec.longTasks.maxMs = Math.max(rec.longTasks.maxMs, Math.round(ms)); crash("longtask", `main thread blocked ${Math.round(ms)} ms (${source})`, ""); }
  const onError = (e) => { const er = e.error, m = er?.message || e.message || "error", s = er?.stack || `${e.filename || ""}:${e.lineno || 0}:${e.colno || 0}`; errorEntry(m, s); crash("error", m, s); };
  const onRejection = (e) => { const r = e.reason, m = r?.message ?? String(r); errorEntry(m, r?.stack || ""); crash("unhandledrejection", m, r?.stack || ""); };
  // a lost WebGL context is a crash only if it is not restored within 5 s of the page being visible (mobile OSes drop
  // backgrounded tabs' contexts and give them back). Mark a canvas you dispose on purpose with data-gl-disposed.
  const pendingLost = new Set();
  const onContextLost = (e) => {
    const c = e.target;
    if (!(c instanceof HTMLCanvasElement) || c.dataset.glDisposed) return;
    let timer = 0;
    const p = {};
    const restored = () => p.end();
    p.end = () => { pendingLost.delete(p); clearTimeout(timer); document.removeEventListener("visibilitychange", arm); c.removeEventListener("webglcontextrestored", restored); };
    p.give = () => { p.end(); crash("webglcontextlost", `WebGL context lost and not restored (canvas ${c.width}x${c.height})`, ""); };
    function arm() { if (document.visibilityState !== "visible") { clearTimeout(timer); timer = 0; return; } p.seen = true; if (!timer) timer = setTimeout(p.give, RESTORE_WAIT_MS); }
    c.addEventListener("webglcontextrestored", restored); document.addEventListener("visibilitychange", arm); pendingLost.add(p); arm();
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  window.addEventListener("webglcontextlost", onContextLost, true);

  // ---- lifecycle ----
  const onVis = () => { if (document.visibilityState === "hidden") { flushTel(true); summarise(); visibleSince = -1; } else visibleSince = performance.now(); };
  const onPageHide = (e) => { if (!e?.persisted) for (const p of [...pendingLost]) (p.seen ? p.give : p.end)(); flushTel(true); };
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("pagehide", onPageHide);
  const early = () => setTimeout(() => flushTel(false), 3000);
  if (document.readyState === "complete") early(); else window.addEventListener("load", early, { once: true });

  // ---- this visit's pages (visit category): kept in sessionStorage for this tab, sent only with a report ----
  const pageStart = Date.now();
  let maxDepth = 0;
  const depthNow = () => { const h = Math.max(document.documentElement.scrollHeight, 1); return Math.min(100, Math.round(((scrollY + innerHeight) / h) * 100)); };
  const onScrollDepth = () => { maxDepth = Math.max(maxDepth, depthNow()); };
  addEventListener("scroll", onScrollDepth, { passive: true });
  function visitTrail(save) {
    const v = tab.get("fr.visit") || { start: Date.now(), entry: location.pathname, referrer: "", pages: [] };
    if (!v.pages.length) { const r = safe(() => new URL(document.referrer), null); v.referrer = r && r.host !== location.host ? r.host : ""; }
    let cur = v.pages.find((p) => p.at === pageStart);
    if (!cur) { cur = { path: location.pathname, at: pageStart, depth: 0 }; v.pages.push(cur); v.pages = v.pages.slice(-30); }
    cur.depth = Math.max(cur.depth, maxDepth, depthNow());
    if (save) tab.set("fr.visit", v);
    return { entry: v.entry, referrer: v.referrer, pages: v.pages.map((p) => ({ path: p.path, s: Math.round((p.at - v.start) / 1000), depth: p.depth })) };
  }
  cfgP.then(() => { if (allow("visit")) visitTrail(true); });

  // ---- reading depth (reading category): seconds per section and the furthest point, sent as increments on hide ----
  let reading = null;
  function startReading() {
    const rc = cfg?.reading || { root: "main, article", sections: "h2, h3" };
    const rootEl = safe(() => document.querySelector(rc.root), null) || document.body;
    const secs = readingSections(rootEl, rc.sections || "h2, h3");
    const top = { key: "top", label: "Opening", ord: 0, el: null };
    reading = { all: [top, ...secs], ms: new Map(), seen: new Set(), sentSeen: new Set(), sentDepth: 0, sentMs: 0, total: 0, first: true, timer: 0 };
    const step = () => {
      if (document.visibilityState !== "visible") return;
      const line = innerHeight * 0.4;
      let cur = top;
      for (const sct of secs) { const r = sct.el.getBoundingClientRect(); if (r.top < innerHeight) reading.seen.add(sct.key); if (r.top <= line) cur = sct; }
      if (scrollY < 1 || cur === top) reading.seen.add("top");
      reading.ms.set(cur.key, (reading.ms.get(cur.key) || 0) + 1000); reading.total += 1000;
      onScrollDepth();
    };
    reading.timer = setInterval(step, 1000);
    step();
  }
  function flushReading() {
    if (!reading || !allow("reading") || !web) return;
    const depth = Math.max(maxDepth, depthNow());
    const sections = reading.all.map((x) => {
      const ms = reading.ms.get(x.key) || 0, reached = reading.seen.has(x.key) && !reading.sentSeen.has(x.key);
      return { key: x.key, label: x.label, ord: x.ord, ms, reached };
    }).filter((x) => reading.first || x.ms || x.reached);
    const doc = { path: location.pathname, first: reading.first, depth: depth - reading.sentDepth, ms: reading.total - reading.sentMs, sections, webdriver: !!navigator.webdriver };
    if (!doc.first && !doc.depth && !doc.ms && !sections.length) return;
    reading.first = false; reading.sentDepth = depth; reading.sentMs = reading.total; reading.ms.clear();
    for (const x of sections) if (x.reached) reading.sentSeen.add(x.key);
    send("/read", doc, true);
  }
  cfgP.then(() => { if (allow("reading")) { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startReading, { once: true }); else startReading(); } });
  const onHideRead = () => { if (document.visibilityState === "hidden") { flushReading(); if (allow("visit")) visitTrail(true); } };
  const onPageHideRead = () => { flushReading(); if (allow("visit")) visitTrail(true); };
  document.addEventListener("visibilitychange", onHideRead);
  window.addEventListener("pagehide", onPageHideRead);

  // ---- screenshot ----
  function scaled(src) {
    const w = src.width || src.naturalWidth, h = src.height || src.naturalHeight;
    if (!w || !h) return null;
    const k = Math.min(1, SHOT_MAX_W / w), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    try { const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(src, 0, 0, c.width, c.height); } catch { return null; } // JPEG has no alpha: transparent → white
    return c;
  }
  function largestCanvas() {
    const cs = [...document.querySelectorAll("canvas")].filter((c) => c.width * c.height > 40000 && !c.closest(".fr-root"));
    if (!cs.length) return null;
    const src = cs.sort((a, b) => b.width * b.height - a.width * a.height)[0];
    return new Promise((resolve) => requestAnimationFrame(() => resolve(scaled(src)))); // WebGL: read back in the frame it was drawn
  }
  async function takeShot() {
    let src = null;
    try { src = await (o.screenshot ? o.screenshot() : plugins.find((p) => p.screenshot)?.screenshot() ?? largestCanvas()); } catch { return null; }
    if (!src) return null;
    const max = cfg?.limits?.screenshot || 1e6;
    if (typeof src === "string") return /^data:image\/(png|jpeg|webp);base64,/.test(src) && src.length <= max ? src : null;
    const c = scaled(src);
    if (!c) return null;
    for (const q of [0.8, 0.6, 0.4, 0.25]) { const d = safe(() => c.toDataURL("image/jpeg", q), null); if (d && d.length <= max) return d; }
    return null;
  }

  // ---- UI ----
  let root = null, dialog = null;
  const css = (u) => {
    const [v, h] = u.position.split("-");
    return `
.fr-root{--fr-bg:#ffffff;--fr-fg:#1c1b19;--fr-sub:#6b6862;--fr-line:rgba(28,27,25,.14);--fr-chip:rgba(28,27,25,.06);--fr-accent:${u.accent || "#1c1b19"};--fr-on-accent:#ffffff;--fr-shadow:0 10px 40px rgba(0,0,0,.16);
 --fr-radius:14px;--fr-font:ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;font:14px/1.45 var(--fr-font);color:var(--fr-fg)}
.fr-root[data-theme=dark]{--fr-bg:#1b1b1a;--fr-fg:#ecebe7;--fr-sub:#9a978f;--fr-line:rgba(236,235,231,.16);--fr-chip:rgba(236,235,231,.08);--fr-accent:${u.accent || "#ecebe7"};--fr-on-accent:#121212;--fr-shadow:0 10px 40px rgba(0,0,0,.5)}
.fr-root *{box-sizing:border-box}
.fr-btn{position:fixed;${v}:calc(14px + env(safe-area-inset-${v},0px));${h}:calc(14px + env(safe-area-inset-${h},0px));z-index:2147483000;display:inline-flex;align-items:center;justify-content:center;gap:6px;
 height:40px;min-width:40px;padding:0 ${u.label ? "14px 0 11px" : "0"};border-radius:999px;border:1px solid var(--fr-line);background:color-mix(in srgb,var(--fr-bg) 82%,transparent);color:var(--fr-fg);
 -webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);box-shadow:0 2px 10px rgba(0,0,0,.1);cursor:pointer;font:500 13px/1 var(--fr-font);opacity:.82;transition:opacity .15s,transform .15s;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
.fr-btn:hover,.fr-btn:focus-visible{opacity:1}.fr-btn:active{transform:scale(.96)}
.fr-back{position:fixed;inset:0;z-index:2147483001;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;padding:16px}
.fr-dlg{width:min(440px,100%);max-height:calc(100% - 32px);overflow:auto;background:var(--fr-bg);color:var(--fr-fg);border:1px solid var(--fr-line);border-radius:var(--fr-radius);box-shadow:var(--fr-shadow);padding:16px 18px 14px}
.fr-dlg h2{margin:0 0 12px;font:600 15px/1.2 var(--fr-font);display:flex;align-items:center;gap:8px}
.fr-kinds{display:flex;gap:4px;padding:3px;background:var(--fr-chip);border-radius:10px;margin-bottom:10px}.fr-kinds button{flex:1;border:0;background:transparent;color:var(--fr-sub);border-radius:8px;padding:6px 0;font:500 13px/1 var(--fr-font);cursor:pointer}
.fr-kinds button[aria-pressed=true]{background:var(--fr-bg);color:var(--fr-fg);box-shadow:0 1px 3px rgba(0,0,0,.12)}
.fr-dlg textarea{display:block;width:100%;min-height:100px;border-radius:10px;border:1px solid var(--fr-line);background:transparent;color:inherit;padding:9px 10px;font:16px/1.4 var(--fr-font);resize:vertical}
.fr-dlg textarea:focus,.fr-th input:focus{outline:2px solid color-mix(in srgb,var(--fr-accent) 40%,transparent);outline-offset:1px}
.fr-row{display:flex;align-items:center;gap:8px;margin-top:10px;font-size:13px;color:var(--fr-sub)}.fr-row label{display:flex;gap:6px;align-items:center;cursor:pointer}.fr-row input{width:16px;height:16px;accent-color:var(--fr-accent)}
.fr-shot{display:block;max-width:100%;max-height:120px;margin-top:8px;border-radius:8px;border:1px solid var(--fr-line)}
.fr-acts{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}.fr-acts button{min-height:38px;padding:0 16px;border-radius:10px;border:1px solid var(--fr-line);background:transparent;color:inherit;font:600 13px/1 var(--fr-font);cursor:pointer}
.fr-acts .fr-send{background:var(--fr-accent);border-color:var(--fr-accent);color:var(--fr-on-accent)}.fr-acts button:disabled{opacity:.5;cursor:default}
.fr-msg{margin-top:8px;font-size:12px;color:var(--fr-sub);min-height:1em}.fr-sub{color:var(--fr-sub);font-size:12px}.fr-sub a{color:inherit}
.fr-details{display:grid;gap:6px;margin-top:8px;font-size:13px;color:var(--fr-sub)}.fr-details label{display:flex;gap:6px;align-items:center;cursor:pointer}.fr-details input{width:16px;height:16px;accent-color:var(--fr-accent)}.fr-shot[hidden]{display:none}
.fr-hp{position:absolute!important;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none}.fr-ts{margin-top:8px}.fr-ts:empty{display:none}
details.fr-what{margin-top:10px;font-size:12px;color:var(--fr-sub)}details.fr-what summary{cursor:pointer}
.fr-th-h{margin:16px 0 4px;font:600 12px/1 var(--fr-font);color:var(--fr-sub)}.fr-th{border-top:1px solid var(--fr-line);padding:7px 0;font-size:13px}
.fr-th summary{display:flex;gap:8px;align-items:center;cursor:pointer;list-style:none}.fr-th summary::-webkit-details-marker{display:none}
.fr-chip{flex:none;border-radius:999px;padding:2px 8px;font-size:11px;background:var(--fr-chip);color:var(--fr-sub)}.fr-chip[data-stage=shipped]{color:#1d7a46}.fr-root[data-theme=dark] .fr-chip[data-stage=shipped]{color:#7ee2a8}
.fr-th-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fr-ev{margin:6px 0 0 2px;white-space:pre-wrap}.fr-ev[data-by=reporter]{color:var(--fr-sub)}
.fr-reply{display:flex;gap:6px;margin-top:6px}.fr-reply input{flex:1;min-height:34px;border-radius:8px;border:1px solid var(--fr-line);background:transparent;color:inherit;padding:0 8px;font:16px/1 var(--fr-font)}
.fr-reply button{border:1px solid var(--fr-line);border-radius:8px;background:transparent;color:inherit;padding:0 10px;cursor:pointer;font:500 12px/1 var(--fr-font)}
.fr-consent{position:fixed;left:50%;bottom:calc(14px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:2147483002;width:min(560px,calc(100% - 24px));background:var(--fr-bg);color:var(--fr-fg);
 border:1px solid var(--fr-line);border-radius:var(--fr-radius);box-shadow:var(--fr-shadow);padding:14px 16px;font-size:13px}
.fr-consent p{margin:0 0 10px}.fr-consent .fr-acts{margin-top:0}
.fr-pill{position:absolute;z-index:2147483000;display:inline-flex;align-items:stretch;height:34px;border-radius:999px;border:1px solid var(--fr-line);background:var(--fr-bg);color:var(--fr-fg);overflow:hidden;
 box-shadow:0 4px 16px rgba(0,0,0,.16);font:600 13px/1 var(--fr-font)}
.fr-pill button{display:inline-flex;align-items:center;gap:6px;padding:0 12px;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
.fr-pill button+button{border-left:1px solid var(--fr-line)}.fr-pill button:hover{background:var(--fr-chip)}
.fr-dlg>.fr-sub{margin:-4px 0 8px}.fr-before{margin:0 0 8px;padding:8px 10px;border-radius:10px;background:var(--fr-chip);font-size:13px;color:var(--fr-sub);max-height:7.5em;overflow:auto;white-space:pre-wrap}
.fr-note{display:block;width:100%;min-height:36px;margin-top:8px;border-radius:10px;border:1px solid var(--fr-line);background:transparent;color:inherit;padding:0 10px;font:16px/1.4 var(--fr-font)}`;
  };
  const theme = (u) => (u.theme === "light" || u.theme === "dark" ? u.theme : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  function mount() {
    if (root) return;
    const u = ui();
    root = document.createElement("div"); root.className = "fr-root"; root.dataset.theme = theme(u);
    const style = document.createElement("style"); style.textContent = css(u); root.appendChild(style);
    if (u.button) {
      const b = document.createElement("button"); b.type = "button"; b.className = "fr-btn"; b.title = u.title; b.setAttribute("aria-label", u.title);
      b.innerHTML = svg(u.icon) + (u.label ? `<span></span>` : ""); if (u.label) b.lastChild.textContent = u.label;
      b.addEventListener("click", (e) => { e.stopPropagation(); open(); });
      for (const ev of ["pointerdown", "touchstart", "mousedown"]) b.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
      root.appendChild(b);
    }
    document.body.appendChild(root);
  }
  const onKey = (e) => {
    const sc = ui().shortcut; if (!sc || dialog) return;
    if (e.target?.closest?.("input,textarea,select,[contenteditable=''],[contenteditable=true]")) return;
    const parts = sc.toLowerCase().split("+"), key = parts.pop();
    const want = { alt: parts.includes("alt"), shift: parts.includes("shift"), ctrl: parts.includes("ctrl"), meta: parts.includes("meta") || parts.includes("mod") };
    if (e.altKey === want.alt && e.shiftKey === want.shift && e.ctrlKey === want.ctrl && e.metaKey === want.meta && (e.key.toLowerCase() === key || e.code.toLowerCase() === `key${key}`)) { e.preventDefault(); open(); }
  };
  document.addEventListener("keydown", onKey);

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  async function renderThreads(box) {
    const mine = threads.list().slice(0, 8);
    box.textContent = "";
    if (!mine.length || !web) return;
    box.appendChild(el("div", "fr-th-h", "Your reports"));
    const all = await Promise.all(mine.map((r) => threads.load(r)));
    mine.forEach((r, i) => {
      const t = all[i], d = el("details", "fr-th"), s = el("summary");
      const chip = el("span", "fr-chip", t ? STAGE_LABEL[t.stage] || t.stage : "Offline"); chip.dataset.stage = t?.stage || "";
      s.append(chip, el("span", "fr-th-text", r.text || r.id)); d.appendChild(s);
      const form = el("div", "fr-reply"), inp = el("input"), send = el("button", "", "Reply");
      inp.placeholder = t?.stage === "shipped" ? "Still broken? Tell us" : "Add detail"; inp.maxLength = 2000; send.type = "button";
      const fill = (th) => {
        d.querySelectorAll(".fr-ev").forEach((n) => n.remove());
        for (const ev of th?.events || []) { const row = el("div", "fr-ev", `${ev.by === "reporter" ? "You" : "Team"}${ev.stage ? ` · ${STAGE_LABEL[ev.stage] || ev.stage}` : ""}: ${ev.text || ""}`); row.dataset.by = ev.by; d.insertBefore(row, form); }
        if (th) { chip.textContent = STAGE_LABEL[th.stage] || th.stage; chip.dataset.stage = th.stage; }
      };
      send.addEventListener("click", async () => {
        const v = inp.value.trim(); if (!v) return;
        send.disabled = true;
        const th = await threads.reply(r, v, chip.dataset.stage === "shipped" || chip.dataset.stage === "closed");
        send.disabled = false; send.textContent = th ? "Reply" : "Retry";
        if (th) { inp.value = ""; fill(th); }
      });
      form.append(inp, send); d.appendChild(form); fill(t); box.appendChild(d);
    });
  }

  async function open(kind) {
    mount();
    if (dialog) return;
    await cfgP;
    const u = ui();
    root.dataset.theme = theme(u);
    const shotP = allow("screenshot") ? takeShot() : Promise.resolve(null);
    // no canvas to grab: offer a copy of the page instead (config.snapshot), taken now so it shows what they were looking at
    const snapP = shotP.then((s) => (!s && allow("screenshot") && cfg.snapshot && web ? safe(() => pageSnapshot(document, { maxBytes: cfg.snapshot.maxBytes, scrollY }), "") : ""));
    const back = el("div", "fr-back"); dialog = back;
    const dlg = el("div", "fr-dlg"); dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-label", u.title);
    const h = el("h2"); h.innerHTML = svg(u.icon, 18); h.appendChild(document.createTextNode(u.title)); dlg.appendChild(h);
    let cur = u.kinds.includes(kind) ? kind : u.kinds[0];
    const ta = el("textarea"); ta.maxLength = cfg.limits?.text || 4000;
    if (u.kinds.length > 1) {
      const seg = el("div", "fr-kinds"); seg.setAttribute("role", "group");
      for (const k of u.kinds) {
        const b = el("button", "", KIND_LABEL[k] || k); b.type = "button"; b.dataset.kind = k; b.setAttribute("aria-pressed", String(k === cur));
        b.addEventListener("click", () => { cur = k; seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); ta.placeholder = prompt(); });
        seg.appendChild(b);
      }
      dlg.appendChild(seg);
    }
    const prompt = () => u.prompt || (u.kinds.length === 1 && cur === "feedback" ? "What's on your mind? A problem, an idea, anything." : KIND_PROMPT[cur] || "");
    ta.placeholder = prompt(); dlg.appendChild(ta);
    // the screenshot: a box unless the site sends it with every report ("report")
    const row = el("div", "fr-row"), lab = el("label"), cb = el("input"), img = el("img", "fr-shot");
    const shotAlways = mode("screenshot") === "report";
    cb.type = "checkbox"; cb.className = "fr-attach"; cb.checked = shotAlways || mode("screenshot") === "on"; cb.disabled = true; lab.append(cb, document.createTextNode(" Attach screenshot")); row.appendChild(lab);
    img.hidden = true; img.alt = "";
    if (allow("screenshot")) { if (shotAlways) row.hidden = true; dlg.append(row, img); }
    // the other details the reader chooses (collect.<k> "on" / "off", or offered where consent turns them off)
    const DETAIL_TEXT = { visit: "the pages you opened in this tab", state: "the app's current state", telemetry: "performance numbers for this visit", perf: "time per part of the app", device: "a random id for this browser" };
    const boxes = Object.keys(DETAIL_TEXT).filter((k) => may(k) && ticks(k)).map((k) => {
      const l = el("label", "fr-detail"), c = el("input"); c.type = "checkbox"; c.dataset.detail = k; c.checked = mode(k) === "on";
      l.append(c, document.createTextNode(" Include " + DETAIL_TEXT[k])); return l;
    });
    if (boxes.length) { const box = el("div", "fr-details"); box.append(...boxes); dlg.appendChild(box); }
    const what = el("details", "fr-what"); what.appendChild(el("summary", "", "What's sent"));
    const sent = ["your text", "the page and build", "browser type and screen size", "recent errors"];
    for (const k of Object.keys(DETAIL_TEXT)) if (allow(k) && !ticks(k)) sent.push(DETAIL_TEXT[k]);
    if (shotAlways) sent.push("a screenshot");
    what.appendChild(el("div", "", sent.join(", ") + "."));
    if (cfg.privacyPage) { const a = el("a", "", "Privacy"); a.href = cfg.privacyPage; a.target = "_blank"; a.rel = "noopener"; const p = el("div", "fr-sub"); p.append(a); what.appendChild(p); }
    dlg.appendChild(what);
    const msg = el("div", "fr-msg"); msg.setAttribute("role", "status");
    const acts = el("div", "fr-acts"), cancel = el("button", "", "Cancel"), send = el("button", "fr-send", "Send"); cancel.type = send.type = "button"; acts.append(cancel, send);
    const th = el("div", "fr-threads");
    const g = guardBox(dlg);
    dlg.append(msg, acts, th); back.appendChild(dlg);
    for (const ev of ["keydown", "keyup", "keypress", "pointerdown", "touchstart", "mousedown", "wheel"]) back.addEventListener(ev, (e) => e.stopPropagation(), { passive: ev !== "keydown" });
    const close = () => { back.remove(); dialog = null; document.removeEventListener("keydown", esc, true); };
    const esc = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    document.addEventListener("keydown", esc, true);
    back.addEventListener("click", (e) => { if (e.target === back) close(); });
    cancel.addEventListener("click", close);
    let shot = null;
    let snap = "";
    Promise.all([shotP, snapP]).then(([s, p]) => {
      shot = s; snap = p;
      if (s) { img.src = s; cb.disabled = false; img.hidden = false; }
      else if (p) { cb.disabled = false; lab.lastChild.textContent = " Attach a copy of this page"; }
      else lab.lastChild.textContent = " No screenshot available";
    });
    cb.addEventListener("change", () => { img.hidden = !cb.checked || !shot; });
    send.addEventListener("click", async () => {
      const text = ta.value.trim();
      if (!text) { msg.textContent = "Please write a few words."; ta.focus(); return; }
      send.disabled = true; msg.textContent = "Sending…";
      const details = [...dlg.querySelectorAll("input[data-detail]")].filter((c) => c.checked).map((c) => c.dataset.detail);
      if (shotAlways) { const [s, p] = await Promise.all([shotP, snapP]); shot = s; snap = p; } // promised in "What's sent"
      if (cb.checked && (shot || snap) && ["on", "off"].includes(mode("screenshot"))) details.push("screenshot");
      const ok = await report(text, { kind: cur, screenshot: cb.checked ? shot : null, snapshot: cb.checked && !shot ? snap : "", details, guard: g && (await g.fields()) });
      if (ok) { msg.textContent = web ? "Sent. Thank you!" : "Saved locally (not on a server)."; setTimeout(close, 900); }
      else { msg.textContent = lastError ? `Couldn't send: ${lastError}.` : "Couldn't send. Check your connection and try again."; send.disabled = false; g?.reset(); }
    });
    root.appendChild(back);
    renderThreads(th);
    setTimeout(() => ta.focus(), 0);
  }

  // ---- abuse guard (config.guard): a hidden field bots fill, the time spent in the dialog, Turnstile when the site uses it ----
  let tsP = null;
  const loadTurnstile = () => (tsP ||= new Promise((res, rej) => {
    if (window.turnstile) return res(window.turnstile);
    const sc = document.createElement("script"); sc.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"; sc.async = true;
    sc.onload = () => res(window.turnstile); sc.onerror = () => { tsP = null; rej(new Error("turnstile")); }; document.head.appendChild(sc);
  }));
  function guardBox(dlg) {
    if (!cfg.guard) return null;
    const t0 = performance.now();
    const hp = el("input", "fr-hp"); hp.name = "website"; hp.tabIndex = -1; hp.autocomplete = "off"; hp.setAttribute("aria-hidden", "true");
    dlg.appendChild(hp);
    let token = "", wid = null;
    const waiting = [];
    if (cfg.guard.turnstile && web) {
      const box = el("div", "fr-ts"); dlg.appendChild(box);
      loadTurnstile().then((ts) => {
        wid = ts.render(box, { sitekey: cfg.guard.turnstile, appearance: "interaction-only", size: "flexible", theme: root.dataset.theme === "dark" ? "dark" : "light",
          callback: (t) => { token = t; waiting.splice(0).forEach((f) => f(t)); }, "expired-callback": () => { token = ""; } });
      }).catch(() => {});
    }
    return {
      async fields() {
        const out = { hp: hp.value, fillMs: Math.round(performance.now() - t0) };
        if (cfg.guard.turnstile) out.turnstile = token || (await new Promise((r) => { waiting.push(r); setTimeout(() => r(""), 10000); }));
        return out;
      },
      reset() { token = ""; if (wid != null) safe(() => window.turnstile.reset(wid)); },
    };
  }

  /** Sends a report; resolves the server's answer ({ok, id}) or false. */
  async function report(text, { kind = "bug", screenshot = null, rating, question, extra, edit, snapshot = "", details = [], guard = null } = {}) {
    await cfgP;
    details = (Array.isArray(details) ? details : []).filter((k) => may(k));
    const ctx = { ...context(), ...(extra || {}) };
    if (!rides("perf", details)) delete ctx.spans;
    if (!rides("telemetry", details)) for (const k of ["load", "fps", "memory", "longTasks", "vitals", "timing"]) delete ctx[k];
    const doc = { id: rid(), kind, text: clip(text, cfg.limits?.text || 4000), build: build(), sessionId, deviceId: rides("device", details) ? deviceId(true) : "", path: location.pathname, context: ctx };
    if (rides("state", details)) { doc.state = state(); doc.plugins = pluginContext(); }
    if (details.length) doc.details = details;
    if (rating != null) doc.rating = rating;
    if (question) doc.question = clip(question, 300);
    if (rides("visit", details)) doc.visit = visitTrail(allow("visit"));
    if ((kind === "edit" || kind === "comment") && edit) doc.edit = edit;
    if (screenshot && allow("screenshot")) doc.screenshot = screenshot;
    if (snapshot && allow("screenshot") && cfg.snapshot) doc.snapshot = snapshot;
    if (kind !== "crash") doc.threadKey = threads.newKey();
    if (guard && typeof guard === "object") for (const k of ["hp", "fillMs", "turnstile"]) if (guard[k] !== undefined) doc[k] = guard[k];
    const r = await send("/report", doc, false);
    if (r && r.ok !== false && doc.threadKey && web && r.thread) threads.remember(r.id || doc.id, doc.threadKey, text, kind);
    return r && r.ok !== false ? r : false;
  }

  // ---- suggested edits (config.edits): select text, change it, send it as a report of kind "edit" ----
  let pill = null, picked = null;
  const hidePill = () => { pill?.remove(); pill = null; };
  function selectionInfo() {
    const ec = cfg?.edits; if (!ec) return null;
    const sel = getSelection(); if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const text = sel.toString().trim(); if (text.length < 2 || text.length > (ec.maxChars || 2000)) return null;
    const range = sel.getRangeAt(0), node = range.commonAncestorContainer, elx = node.nodeType === 1 ? node : node.parentElement;
    if (!elx || elx.closest(".fr-root, input, textarea, [contenteditable=''], [contenteditable=true], pre, code, nav, button")) return null;
    const scope = safe(() => elx.closest(ec.selector || "main, article"), null); if (!scope) return null;
    const block = elx.closest("p, li, td, th, blockquote, figcaption, h1, h2, h3, h4, h5, h6, dd, dt") || elx;
    let heading = null;
    const hs = [...scope.querySelectorAll("h1, h2, h3, h4")];
    for (const h of hs) if (h === block || h.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING) heading = h;
    return { text, rect: range.getBoundingClientRect(), context: clip(block.textContent.trim().replace(/\s+/g, " "), 1500), heading: heading ? clip(heading.textContent.trim(), 200) : "", anchor: heading?.id ? clip(heading.id, 100) : "" };
  }
  const onSelect = () => setTimeout(() => {
    if (dialog) return;
    const info = selectionInfo();
    if (!info) { hidePill(); return; }
    picked = info; mount(); root.dataset.theme = theme(ui());
    if (!pill) {
      pill = el("div", "fr-pill");
      const mk = (act, label, svg) => { const b = el("button"); b.type = "button"; b.dataset.act = act; b.innerHTML = svg; b.append(document.createTextNode(label)); return b; };
      pill.append(
        mk("edit", "Suggest edit", `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="m13.5 6.5 4 4"/></svg>`),
        mk("comment", "Comment", `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>`));
      for (const ev of ["pointerdown", "mousedown", "touchstart"]) pill.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); }, { passive: false });
      pill.addEventListener("click", (e) => { e.stopPropagation(); const b = e.target.closest("button"); if (!b) return; const p = picked; hidePill(); suggestEdit(p, b.dataset.act); });
      root.appendChild(pill);
    }
    // below the selection (phones show their own menu above it), kept inside the viewport
    const r = info.rect, w = 216;
    pill.style.left = `${Math.round(Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8) + scrollX)}px`;
    pill.style.top = `${Math.round((r.bottom + 44 > innerHeight ? r.top - 44 : r.bottom + 10) + scrollY)}px`;
  }, 0);
  document.addEventListener("selectionchange", onSelect);

  /** The edit (or, with mode "comment", comment) dialog for a selection (default: the current one). Resolves when it closes. */
  async function suggestEdit(info, mode = "edit") {
    const cm = mode === "comment";
    await cfgP;
    if (!cfg.edits || dialog) return false;
    info = info || selectionInfo();
    if (!info) return false;
    mount();
    const u = ui();
    root.dataset.theme = theme(u);
    const back = el("div", "fr-back"); dialog = back;
    const dlg = el("div", "fr-dlg"); dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-label", cm ? "Comment on this text" : "Suggest an edit");
    dlg.appendChild(el("h2", "", cm ? "Comment on this text" : "Suggest an edit"));
    if (info.heading) dlg.appendChild(el("div", "fr-sub", `Under “${info.heading}”`));
    const before = el("div", "fr-before", info.text); before.setAttribute("aria-label", "Original text");
    const ta = el("textarea"); ta.value = cm ? "" : info.text; ta.maxLength = cm ? (cfg.limits?.text || 4000) : (cfg.edits.maxChars || 2000); ta.setAttribute("aria-label", cm ? "Your comment" : "Your version");
    if (cm) ta.placeholder = "What's wrong, unclear or missing here?";
    const note = el("input", "fr-note"); note.placeholder = "Why? (optional)"; note.maxLength = 500;
    const msg = el("div", "fr-msg"); msg.setAttribute("role", "status");
    const acts = el("div", "fr-acts"), cancel = el("button", "", "Cancel"), send = el("button", "fr-send", cm ? "Send comment" : "Send edit"); cancel.type = send.type = "button"; acts.append(cancel, send);
    const what = el("details", "fr-what"); what.appendChild(el("summary", "", "What's sent"));
    what.appendChild(el("div", "", (cm ? "Your comment, the text you selected" : "The text before and after") + ", the paragraph it's in, the page and build" + (allow("visit") ? ", and the pages you opened in this tab" : "") + ". Nothing changes on the page until the owner accepts it."));
    dlg.append(before, ta, ...(cm ? [] : [note]), what);
    const g = guardBox(dlg);
    dlg.append(msg, acts); back.appendChild(dlg);
    for (const ev of ["keydown", "keyup", "keypress", "pointerdown", "touchstart", "mousedown", "wheel"]) back.addEventListener(ev, (e) => e.stopPropagation(), { passive: ev !== "keydown" });
    let done;
    const closed = new Promise((r) => { done = r; });
    const close = (v) => { back.remove(); dialog = null; document.removeEventListener("keydown", escK, true); done(v); };
    const escK = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(false); } };
    document.addEventListener("keydown", escK, true);
    back.addEventListener("click", (e) => { if (e.target === back) close(false); });
    cancel.addEventListener("click", () => close(false));
    send.addEventListener("click", async () => {
      if (cm) {
        const text = ta.value.trim();
        if (!text) { msg.textContent = "Please write a few words."; ta.focus(); return; }
        send.disabled = true; msg.textContent = "Sending…";
        const ok = await report(text, { kind: "comment", edit: { before: info.text, after: info.text, context: info.context, heading: info.heading, anchor: info.anchor }, guard: g && (await g.fields()) });
        if (ok) { msg.textContent = web ? "Sent. Thank you!" : "Saved locally (not on a server)."; setTimeout(() => close(ok), 900); }
        else { msg.textContent = lastError ? `Couldn't send: ${lastError}.` : "Couldn't send. Check your connection and try again."; send.disabled = false; g?.reset(); }
        return;
      }
      const after = ta.value;
      if (after.trim() === info.text.trim()) { msg.textContent = "Change the text first."; ta.focus(); return; }
      send.disabled = true; msg.textContent = "Sending…";
      const text = note.value.trim() || clip(`“${info.text}” → “${after}”`, 300);
      const ok = await report(text, { kind: "edit", edit: { before: info.text, after, context: info.context, heading: info.heading, anchor: info.anchor }, guard: g && (await g.fields()) });
      if (ok) { msg.textContent = web ? "Sent. Thank you!" : "Saved locally (not on a server)."; setTimeout(() => close(ok), 900); }
      else { msg.textContent = lastError ? `Couldn't send: ${lastError}.` : "Couldn't send. Check your connection and try again."; send.disabled = false; }
    });
    root.appendChild(back);
    setTimeout(() => { ta.focus(); if (!cm) ta.select(); }, 0);
    return closed;
  }

  // ---- consent ----
  function consentBanner() {
    const ask = cfg?.consent?.ask || [];
    if (!ask.length || cfg.consent.decided) return;
    mount();
    const box = el("div", "fr-consent"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Privacy choices");
    const labels = ask.map((k) => (cfg.consent.labels?.[k] || k).toLowerCase());
    const p = el("p", "", `To find and fix problems faster, this site would like to collect ${labels.length > 1 ? labels.slice(0, -1).join(", ") + " and " + labels.at(-1) : labels[0]}. Reports you send and crash reports are collected either way.`);
    if (cfg.privacyPage) { const a = el("a", "", "Details"); a.href = cfg.privacyPage; p.append(" ", a); }
    const acts = el("div", "fr-acts"), no = el("button", "", "No thanks"), yes = el("button", "fr-send", "Allow");
    no.type = yes.type = "button"; acts.append(no, yes); box.append(p, acts); root.appendChild(box);
    const decide = async (list) => { consent(list); box.remove(); };
    no.addEventListener("click", () => decide([]));
    yes.addEventListener("click", () => decide(ask));
  }
  /** Records the visitor's choice (cookie fr_consent, read by the Worker) and reloads the resolved config. */
  async function consent(list) {
    const v = list.length ? list.join(",") : "none";
    document.cookie = `fr_consent=${encodeURIComponent(v)}; Max-Age=${180 * 86400}; Path=/; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    store.set("fr.consent", { v, at: new Date().toISOString() });
    if (web) { const c = await fetch(`${base}/config.json`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null); if (c) cfg = c; }
    else cfg = { ...cfg, consent: { ...cfg.consent, decided: true, accepted: list }, allow: { ...cfg.allow, ...Object.fromEntries(list.map((k) => [k, true])) } };
  }

  // the button is mounted at once with defaults (so it never pops in late), then again with the site's config
  const start = () => {
    mount();
    cfgP.then(() => { const was = root; root = null; was?.remove(); mount(); consentBanner(); });
  };
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start, { once: true });

  const api = {
    sessionId, loaded: cfgP, open, report, consent, suggestEdit,
    get config() { return cfg; },
    /** Marks the app usable (load.readyMs, once). */
    ready() { if (rec.load.readyMs == null) { rec.load.readyMs = now(); rec.stages.push(["ready", rec.load.readyMs]); } },
    mark(name) { if (rec.stages.length < 50) rec.stages.push([clip(name, 40), now()]); },
    /** Times fn as part `name` (sync or async); returns fn's result. Kept as quantiles; sent with the perf category. */
    span(name, fn) {
      const t0 = performance.now(), done = () => api.time(name, performance.now() - t0);
      const r = fn(); if (r && typeof r.then === "function") return r.finally(done); done(); return r;
    },
    time(name, ms) { const k = clip(name, 40); let a = spans.get(k); if (!a) { if (spans.size >= 50) return; spans.set(k, (a = [])); } a.push(ms); if (a.length > SPAN_SAMPLES) a.shift(); },
    crash: (e, cause = "caught") => { const m = e?.message ?? String(e); errorEntry(m, e?.stack || ""); return crash(cause, m, e?.stack || ""); },
    flush: () => flushTel(false),
    destroy() {
      window.removeEventListener("error", onError); window.removeEventListener("unhandledrejection", onRejection); window.removeEventListener("webglcontextlost", onContextLost, true);
      for (const p of [...pendingLost]) p.end(); observers.forEach((x) => x.disconnect()); cancelAnimationFrame(raf);
      document.removeEventListener("pointerdown", onTap, true); document.removeEventListener("visibilitychange", onVis); window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", markHidden); window.removeEventListener("pagehide", markHidden); window.removeEventListener("pageshow", markHidden); document.removeEventListener("keydown", onKey);
      document.removeEventListener("selectionchange", onSelect); removeEventListener("scroll", onScrollDepth); document.removeEventListener("visibilitychange", onHideRead); window.removeEventListener("pagehide", onPageHideRead);
      if (reading) clearInterval(reading.timer); hidePill();
      root?.remove(); root = null; window.__fieldreport = undefined;
    },
  };
  window.addEventListener("load", () => { if (!o.manualReady) api.ready(); }, { once: true });
  if (document.readyState === "complete" && !o.manualReady) api.ready();
  for (const p of plugins) safe(() => p.setup?.(api), null);
  window.__fieldreport = api;
  return api;
}

// <script type="module" src="/fr/client.js" data-fieldreport></script> starts itself (data-base, data-build optional).
const me = typeof document !== "undefined" ? document.querySelector("script[type=module][data-fieldreport]") : null;
if (me) init({ base: me.dataset.base || "/fr", build: me.dataset.build || "" });
