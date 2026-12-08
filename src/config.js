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
};

/** Presets: which categories are on. A category set to false is never accepted by the Worker. */
export const PRESETS = {
  minimal: {
    collect: { requests: true, reports: true, crashes: true, screenshot: "ask", telemetry: false, device: false, state: false, perf: false, reading: false },
    retentionDays: { reports: 180, sessions: 30, requests: 30, screenshots: 30 },
  },
  standard: {
    collect: { requests: true, reports: true, crashes: true, screenshot: "ask", telemetry: true, device: true, state: true, perf: false, reading: false },
    retentionDays: { reports: 365, sessions: 90, requests: 90, screenshots: 90 },
  },
  max: {
    collect: { requests: true, reports: true, crashes: true, screenshot: "auto", telemetry: true, device: true, state: true, perf: true, reading: true },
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
    accent: "",             // CSS colour; "" = the theme's
  },
  owner: { cookie: "" },    // a cookie name (value 1) that marks the owner's devices; "" = off
  requests: { sample: 1, skip: ["/fr/", "/favicon.ico"], maxPaths: 200 }, // tier 0 request log
  notify: { debounceSec: 120, urlEnv: "FR_NOTIFY_URL", tokenEnv: "FR_NOTIFY_TOKEN" },
  health: { windowDays: 7, cooldownDays: 7, minSessions: 20, errorFreeMin: 0.98, crashRateMax: 0.02 },
  watch: { worker: "", windowMin: 120, baselineHours: 24, minSessions: 10, minErrors: 3, ratio: 2, margin: 0.1, rollback: false, serverErrors: true },
  ops: { path: "/fr/ops", accessTeam: "", accessAud: "" },
  limits: { body: 64 * 1024, report: 1536 * 1024, screenshot: 1024 * 1024, text: 4000, threadEvents: 100 },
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
  if (!/^\/[\w-]+$/.test(cfg.base)) throw new Error(`fieldreport: base must look like "/fr" (got ${cfg.base})`);
  if (!["bottom-right", "bottom-left", "top-right", "top-left"].includes(cfg.ui.position)) throw new Error("fieldreport: bad ui.position");
  cfg.ui.kinds = cfg.ui.kinds.filter((k) => KINDS.includes(k));
  if (!cfg.ui.kinds.length) cfg.ui.kinds = ["bug"];
  return Object.freeze(cfg);
}

/** Report kinds. People send bug | feature | feedback | survey; the client sends crash; servers file health; agents send agent. */
export const KINDS = ["bug", "feature", "feedback", "survey", "crash", "health", "agent"];
export const CLIENT_KINDS = new Set(["bug", "feature", "feedback", "survey", "crash"]);

/** True when this visitor must opt in to `consent: true` categories. country = request.cf.country (may be ""). */
export function needsConsent(cfg, country) {
  if (cfg.privacy.consentEverywhere) return true;
  if (!country) return true; // unknown: be strict
  const cc = String(country).toUpperCase();
  return cfg.privacy.consentRegions.some((r) => String(r).toUpperCase() === cc);
}

/**
 * What may be collected from this visitor now: { category: false | true | "ask" | "auto" }.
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
    consent: { ask: consentAsk(cfg, country), decided: consented !== null, accepted: consented || [], labels: Object.fromEntries(Object.entries(CATEGORIES).map(([k, c]) => [k, c.label])) },
    privacyPage: cfg.privacy.page || "",
    ui: cfg.ui,
    limits: { text: cfg.limits.text, screenshot: cfg.limits.screenshot },
  };
}
