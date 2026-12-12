// fieldreport config: one object drives what the Worker accepts, what the client collects, the consent banner and the
// privacy page, so they can never disagree. Start from a preset and override single fields:
//
//   import { defineConfig } from "fieldreport/config";
//   export default defineConfig({ app: "blog", preset: "minimal", privacy: { contact: "privacy@example.com" } });
//
// Everything here is plain data (no functions), so the Worker can send the resolved part to the browser as JSON.

/** Data categories. `consent: true` = needs an opt-in where the visitor's region requires consent (see regions below). */
export const CATEGORIES = {
  requests:   { label: "Page requests", desc: "Path, status, timing, country and device class of each request. No cookies, no IP address.", basis: "legitimate interest", consent: false },
  reports:    { label: "Reports you send", desc: "The text you write, the page and build, and the context listed with the report.", basis: "consent (you send it)", consent: false },
  crashes:    { label: "Crash reports", desc: "Script errors and stalls with the page, build and browser type, sent automatically.", basis: "legitimate interest", consent: false },
  screenshot: { label: "Screenshots", desc: "An image of the page, only when you tick the box (or, with auto, when a crash happens).", basis: "consent", consent: false },
  telemetry:  { label: "Session telemetry", desc: "Frame rate, load times, memory and errors of a visit, as one record per visit.", basis: "consent", consent: true },
  device:     { label: "Device id", desc: "A random id kept in this browser so reports and visits from one device can be grouped. Not derived from the device.", basis: "consent", consent: true },
  state:      { label: "App state", desc: "A small snapshot the site chooses (for example the current view), attached to reports.", basis: "legitimate interest", consent: false },
  perf:       { label: "Performance detail", desc: "Time spent per part of the app (for example rendering or physics) and GPU timing.", basis: "consent", consent: true },
  reading:    { label: "Reading and clicks", desc: "How long each section is on screen and where clicks land, summed per page per day.", basis: "consent", consent: true },
  visit:      { label: "Pages in this visit", desc: "The pages you opened in this tab before sending a report, how far down each you got, and the site you came from. Sent only with a report you send.", basis: "consent (you send it)", consent: false },
};

/**
 * Details: the categories that can ride on a report the reader sends, and how each one is sent (collect.<category>):
 *   true | "always"  sent with every report, and collected in the background where the category has a background form
 *                    (telemetry per visit, the device id). For screenshot, true is a box the reader ticks ("off").
 *   "report"         sent with every report the reader sends; nothing in the background
 *   "on" | "off"     a box in the dialog, ticked or not by default ("ask" = "off")
 *   false            never
 * screenshot also takes "auto": a box, and attached to crash reports too. With ui.offerDetails, a detail that is off for
 * a visitor only because their region needs consent is offered as an unticked box: ticking it is consent for that report.
 */
export const DETAILS = ["screenshot", "visit", "state", "device", "telemetry", "perf"];
const DETAIL_MODES = [false, true, "always", "report", "on", "off", "ask"];
/** A box the reader ticks. */
export const optional = (m) => m === "on" || m === "off" || m === "ask";
/** Collected without a report (telemetry per visit, a device id kept in the browser). */
export const background = (m) => m === true || m === "always" || m === "auto";

/** Presets: which categories are on. A category set to false is never accepted by the Worker. */
export const PRESETS = {
  minimal: {
    collect: { requests: true, reports: true, crashes: true, screenshot: "ask", telemetry: false, device: false, state: false, perf: false, reading: false, visit: false },
    retentionDays: { reports: 180, sessions: 30, requests: 30, screenshots: 30 },
  },
  standard: {
    collect: { requests: true, reports: true, crashes: true, screenshot: "ask", telemetry: true, device: true, state: true, perf: false, reading: false, visit: false },
    retentionDays: { reports: 365, sessions: 90, requests: 90, screenshots: 90 },
  },
  max: {
    collect: { requests: true, reports: true, crashes: true, screenshot: "auto", telemetry: true, device: true, state: true, perf: true, reading: true, visit: false },
    retentionDays: { reports: 730, sessions: 180, requests: 180, screenshots: 180 },
  },
};

/** Regions where non-essential collection needs consent (EU, EEA, UK, Switzerland). Override with privacy.consentRegions. */
export const CONSENT_REGIONS = ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL",
  "PL", "PT", "RO", "SK", "SI", "ES", "SE", "IS", "LI", "NO", "GB", "CH"];

export const DEFAULTS = {
  app: "",                  // required: [a-z][a-z0-9-]{0,31}, stored with every row
  preset: "standard",
  base: "/fr",              // route prefix for the API and the client script
  privacy: {
    page: "/privacy",       // policy page path, or false to serve none
    siteName: "",           // shown on the policy page and banner (default: the host)
    contact: "",            // shown on the policy page; strongly recommended
    consentRegions: CONSENT_REGIONS,
    consentEverywhere: false, // true = ask everyone, whatever the region
    extraHtml: "",          // appended to the policy page (trusted, written by the site)
  },
  ui: {
    button: true,           // the floating launcher; false = call fr.open() from your own UI
    position: "bottom-right",
    theme: "auto",          // "auto" | "light" | "dark"
    icon: "beetle",         // "beetle" | "bubble" | an SVG string
    label: "",              // text beside the icon (a pill), "" = round icon button
    kinds: ["bug", "feature", "feedback"],
    shortcut: "alt+shift+f",// opens the dialog; "" = none. Ignored while typing in a field
    title: "Send feedback",
    prompt: "",             // the text box's placeholder; "" = one per kind (with one kind, "feedback": anything at all)
    offerDetails: false,    // true = details off only because of the visitor's region are offered as unticked boxes
    accent: "",             // CSS colour; "" = the theme's
  },
  // The owner's own devices: left out of counts, health rules and reading. cookie = its name ("" = off). With the secret
  // (env[secretEnv]) set, the value must be the token the ops page sets ("Mark this browser"), so it can't be forged;
  // without it, value 1 counts. domain = cookie domain (".example.com" shares it with subdomains). hooks.owner overrides all.
  owner: { cookie: "", domain: "", secretEnv: "FR_OWNER_SECRET" },
  requests: { sample: 1, skip: ["/fr/", "/favicon.ico"], maxPaths: 200 }, // tier 0 request log
  notify: { debounceSec: 120, urlEnv: "FR_NOTIFY_URL", tokenEnv: "FR_NOTIFY_TOKEN" },
  health: { windowDays: 7, cooldownDays: 7, minSessions: 20, errorFreeMin: 0.98, crashRateMax: 0.02 },
  watch: { worker: "", windowMin: 120, baselineHours: 24, minSessions: 10, minErrors: 3, ratio: 2, margin: 0.1, rollback: false, serverErrors: true },
  // path "/" serves ops at the root (an ops-only Worker). apps: "self" = this app's rows only, "*" = every app in the
  // database, or a list of app names: one inbox for many sites.
  ops: { path: "/fr/ops", accessTeam: "", accessAud: "", apps: "self" },
  // Page snapshots: on pages without a canvas, the screenshot box attaches a copy of the page instead (the HTML as the
  // reader saw it, with scripts, form entries and [data-fr-private] elements removed), stored in R2 (FR_BUCKET; without a
  // bucket it is dropped) and shown on the ops page in a sandboxed frame. Uses the screenshot category. Off by default.
  snapshot: { enabled: false, maxBytes: 2 * 1024 * 1024 },
  // Suggested edits: readers select text, change it and send it as a report of kind "edit". Off by default.
  edits: { enabled: false, selector: "main, article", maxChars: 2000 },
  // Reading depth (the reading category): time each section is on screen and how far down readers get, summed per
  // page, section and day. Sections start at the headings matching `sections` inside the first `root` found.
  reading: { root: "main, article", sections: "h2, h3" },
  limits: { body: 64 * 1024, report: 1536 * 1024, screenshot: 1024 * 1024, text: 4000, threadEvents: 100 },
  // Load timing (the telemetry category): the page load's phases (redirect, DNS, connect, TLS, server wait, download,
  // DOM), first contentful paint, the server's Server-Timing entries, and the `resources` slowest files the page loaded
  // (path only, never the query string). Sent with telemetry, so a report on a slow page says where the time went.
  // Off by default.
  timing: { enabled: false, resources: 8 },
  // Abuse guard, for sites anyone can reach. Off by default. The owner skips it when proven (hooks.owner, or the owner
  // cookie signed with the owner secret); an unsigned cookie can be copied, so it doesn't.
  //   perHour: requests one visitor may make per route per hour. A visitor is the IP address hashed with the day and
  //            env[saltEnv]; neither the address nor the hash outlives the hour it counts.
  //   perDay:  what the whole app accepts per UTC day: reports people send, crash reports, and MB of screenshots and
  //            page copies (over it, the report is kept without its images).
  //   minFillMs: a report sent sooner than this after the dialog opened, or with the hidden field filled, is dropped
  //            quietly (bots fill every field and don't wait).
  //   turnstile: with a site key here and the secret in env[secretEnv], reports people send must pass Cloudflare Turnstile.
  guard: {
    enabled: false,
    perHour: { report: 10, tel: 120, read: 240, thread: 30, myData: 10 },
    perDay: { reports: 300, crashes: 500, storedMB: 200 },
    minFillMs: 1500,
    turnstile: { siteKey: "", secretEnv: "FR_TURNSTILE_SECRET" },
    saltEnv: "FR_GUARD_SALT",
  },
};

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
function merge(a, b) {
  if (!isObj(b)) return b === undefined ? a : b;
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = isObj(a?.[k]) && isObj(v) ? merge(a[k], v) : v;
  return out;
}

export const APP_RE = /^[a-z][a-z0-9-]{0,31}$/;

/** Validates and fills a config. Throws on mistakes, so a bad config fails the deploy's tests, not a user's report. */
export function defineConfig(c = {}) {
  if (!APP_RE.test(c.app || "")) throw new Error(`fieldreport: config.app must match ${APP_RE} (got ${JSON.stringify(c.app)})`);
  const preset = c.preset ?? DEFAULTS.preset;
  if (!PRESETS[preset]) throw new Error(`fieldreport: unknown preset ${JSON.stringify(preset)} (minimal | standard | max)`);
  const cfg = merge(merge(DEFAULTS, PRESETS[preset]), c);
  cfg.preset = preset;
  for (const k of Object.keys(cfg.collect)) if (!CATEGORIES[k]) throw new Error(`fieldreport: unknown collect category ${k}`);
  for (const [k, m] of Object.entries(cfg.collect)) {
    const ok = DETAILS.includes(k) ? DETAIL_MODES.includes(m) || (k === "screenshot" && m === "auto") : typeof m === "boolean";
    if (!ok) throw new Error(`fieldreport: collect.${k} can't be ${JSON.stringify(m)} (${DETAILS.includes(k) ? 'false, true, "always", "report", "on", "off"' : "true or false"})`);
  }
  if (!/^\/[\w-]+$/.test(cfg.base)) throw new Error(`fieldreport: base must look like "/fr" (got ${cfg.base})`);
  if (!["bottom-right", "bottom-left", "top-right", "top-left"].includes(cfg.ui.position)) throw new Error("fieldreport: bad ui.position");
  cfg.ui.kinds = cfg.ui.kinds.filter((k) => UI_KINDS.includes(k));
  const apps = cfg.ops.apps;
  if (!(apps === "self" || apps === "*" || (Array.isArray(apps) && apps.every((a) => APP_RE.test(a))))) throw new Error('fieldreport: ops.apps must be "self", "*" or a list of app names');
  if (cfg.ops.path && !/^\/([\w-]+(\/[\w-]+)*)?$/.test(cfg.ops.path)) throw new Error('fieldreport: ops.path must look like "/fr/ops" or "/"');
  if (!cfg.ui.kinds.length) cfg.ui.kinds = ["bug"];
  const count = (v) => Number.isInteger(v) && v >= 0;
  for (const [k, v] of Object.entries({ ...cfg.guard.perHour, ...cfg.guard.perDay, minFillMs: cfg.guard.minFillMs, "timing.resources": cfg.timing.resources }))
    if (!count(v)) throw new Error(`fieldreport: ${k} must be a whole number, 0 or more (got ${JSON.stringify(v)})`);
  for (const k of DETAILS) if (cfg.collect[k] === "always") cfg.collect[k] = true;
  return Object.freeze(cfg);
}

/** Report kinds. People send bug | feature | feedback | survey; the client sends crash; servers file health; agents send agent. */
export const KINDS = ["bug", "feature", "feedback", "survey", "edit", "comment", "crash", "health", "agent"];
export const CLIENT_KINDS = new Set(["bug", "feature", "feedback", "survey", "edit", "comment", "crash"]);
export const UI_KINDS = ["bug", "feature", "feedback", "survey"];

/** True when this visitor must opt in to `consent: true` categories. country = request.cf.country (may be ""). */
export function needsConsent(cfg, country) {
  if (cfg.privacy.consentEverywhere) return true;
  if (!country) return true; // unknown: be strict
  const cc = String(country).toUpperCase();
  return cfg.privacy.consentRegions.some((r) => String(r).toUpperCase() === cc);
}

/**
 * What may be collected from this visitor now: { category: false | true | "report" | "on" | "off" | "ask" | "auto" }.
 * consented = the categories the visitor accepted (from the fr_consent cookie), or null when they have not decided.
 */
export function allowed(cfg, country, consented) {
  const ask = needsConsent(cfg, country);
  const out = {};
  for (const [k, v] of Object.entries(cfg.collect)) {
    if (!v) { out[k] = false; continue; }
    out[k] = ask && CATEGORIES[k].consent && !(consented && consented.includes(k)) ? false : v;
  }
  return out;
}

/** Details this visitor may add to a report by ticking a box, though their region's consent rule turns them off (ui.offerDetails). */
export function optIns(cfg, country, consented) {
  if (!cfg.ui.offerDetails || !needsConsent(cfg, country)) return [];
  return DETAILS.filter((k) => cfg.collect[k] && CATEGORIES[k].consent && !(consented && consented.includes(k)));
}

/**
 * What one report may carry. allow = allowed() for this visitor, optIn = optIns(), picked = the details the reader ticked,
 * people = a report a person sent (a crash carries only what is collected in the background).
 */
export function reportAllow(allow, optIn, picked, people) {
  const out = { ...allow };
  for (const k of DETAILS) {
    let m = allow[k];
    if (!people) { out[k] = k === "screenshot" ? m : background(m); continue; }
    if (!m && optIn.includes(k)) m = "off";
    if (k === "screenshot") { out[k] = m; continue; } // a screenshot travels only when ticked (or "report"): its presence is the tick
    out[k] = optional(m) ? picked.includes(k) : !!m;
  }
  return out;
}

/** Categories the banner should offer this visitor (empty = no banner). */
export function consentAsk(cfg, country) {
  if (!needsConsent(cfg, country)) return [];
  return Object.keys(cfg.collect).filter((k) => cfg.collect[k] && CATEGORIES[k].consent);
}

/** The part of the config the browser needs, resolved for one visitor. */
export function clientConfig(cfg, { country = "", consented = null, build = "" } = {}) {
  return {
    v: 1, app: cfg.app, base: cfg.base, build,
    allow: allowed(cfg, country, consented),
    optIn: optIns(cfg, country, consented),
    consent: { ask: consentAsk(cfg, country), decided: consented !== null, accepted: consented || [], labels: Object.fromEntries(Object.entries(CATEGORIES).map(([k, c]) => [k, c.label])) },
    privacyPage: cfg.privacy.page || "",
    ui: cfg.ui,
    limits: { text: cfg.limits.text, screenshot: cfg.limits.screenshot },
    edits: cfg.edits.enabled ? { selector: cfg.edits.selector, maxChars: cfg.edits.maxChars } : null,
    snapshot: cfg.snapshot.enabled ? { maxBytes: cfg.snapshot.maxBytes } : null,
    timing: cfg.timing.enabled ? { resources: cfg.timing.resources } : null,
    guard: cfg.guard.enabled ? { minFillMs: cfg.guard.minFillMs, turnstile: cfg.guard.turnstile.siteKey || "" } : null,
    reading: cfg.reading,
  };
}
