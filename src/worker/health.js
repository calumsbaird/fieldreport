// Automated reports when things go wrong (kind "health", source "server"):
//   - per visit, on each telemetry write: rules over the visit's numbers (script errors, low frame rate, slow load) plus
//     the site's own rules (hooks.rules). One report per rule per build, with a count: never one per visit.
//   - on the cron: field rates over the last cfg.health.windowDays (error-free share, crash rate), one report per rule per
//     cfg.health.cooldownDays.
// Test browsers and the owner's devices are left out of both.
import { nowIso, num, shortHash } from "./http.js";
import { claim } from "./store.js";
import { notify } from "./notify.js";

/** Built-in visit rules. check(doc) returns the numbers that show the problem, or null. */
export const VISIT_RULES = [
  { id: "errors", label: "Script errors in visits", check: (d) => { const n = Array.isArray(d?.context?.errors) ? d.context.errors.length : 0; return n > 0 ? { errors: n, first: String(d.context.errors[0]?.message ?? "").slice(0, 200) } : null; } },
  { id: "low-fps", label: "Low frame rate: under 30 fps for over 60 s", check: (d) => { const p = num(d?.context?.fps?.p50), s = num(d?.context?.fps?.lowS); return p > 0 && p < 30 && s > 60 ? { fpsP50: p, lowS: s } : null; } },
  { id: "slow-load", label: "Slow load: ready after 10 s", check: (d) => { const ms = num(d?.context?.load?.readyMs); return ms > 10000 ? { ms } : null; } },
];

/** Rules that fire for one doc: [{ rule, numbers }]. A throwing rule is skipped. */
export function runRules(doc, rules) {
  const out = [];
  for (const r of rules) {
    let n = null;
    try { n = r.check(doc); } catch { n = null; }
    if (n) out.push({ rule: r, numbers: n });
  }
  return out;
}

/** Files (or counts) one health report. Same app + rule + build = the same report, count + 1. */
export async function fileHealth(env, b, cfg, { rule, label, build = "", numbers = {}, scope = "visit", country = "", device = "" }) {
  const fp = await shortHash(`health|${rule}|${build}`);
  const at = nowIso();
  const prev = await b.db.prepare("SELECT id FROM fr_reports WHERE app = ?1 AND fingerprint = ?2").bind(cfg.app, fp).first();
  if (prev) {
    await b.db.prepare("UPDATE fr_reports SET count = count + 1, updated_at = ?2, doc = json_set(doc, '$.last', json(?3)) WHERE id = ?1").bind(prev.id, at, JSON.stringify(numbers)).run();
    return { id: prev.id, new: false };
  }
  const id = `health-${fp.slice(0, 20)}`;
  await b.db.prepare(
    "INSERT OR IGNORE INTO fr_reports (id, app, kind, source, build, path, session_id, device_id, country, device, text, fingerprint, count, test, owner, thread_hash, shot, shot_key, doc, created_at, updated_at) " +
    "VALUES (?1, ?2, 'health', 'server', ?3, '', NULL, '', ?4, ?5, ?6, ?7, 1, 0, 0, '', NULL, NULL, ?8, ?9, ?9)",
  ).bind(id, cfg.app, build, country, device, label, fp, JSON.stringify({ scope, rule, numbers, last: numbers }), at).run();
  await notify(env, b, cfg, { app: cfg.app, id, kind: "health", source: "server", reason: `health ${rule}` });
  return { id, new: true };
}

export async function healthOnTel(env, b, cfg, hooks, doc, where) {
  const rules = [...VISIT_RULES, ...(hooks.rules || [])];
  for (const { rule, numbers } of runRules(doc, rules)) {
    await fileHealth(env, b, cfg, { rule: rule.id, label: rule.label, build: String(doc.build || "").slice(0, 64), numbers, scope: "visit", ...where });
  }
}

const r3 = (x) => Math.round(x * 1000) / 1000;

/** Field rates from session rows [{errors, crashes}]: { sessions, errorFree, crashRate }. */
export function fieldStats(rows) {
  const n = rows.length;
  return { sessions: n, errorFree: n ? r3(rows.filter((r) => !r.errors).length / n) : null, crashRate: n ? r3(rows.filter((r) => r.crashes > 0).length / n) : null };
}

/** The cron part: field rules for this app. Returns the rules that fired. */
export async function fieldHealth(env, b, cfg, nowMs = Date.now()) {
  const h = cfg.health;
  const { results } = await b.db.prepare("SELECT errors, crashes FROM fr_sessions WHERE app = ?1 AND updated_at >= ?2 AND test = 0 AND owner = 0 LIMIT 50000")
    .bind(cfg.app, nowIso(nowMs - h.windowDays * 864e5)).all();
  const s = fieldStats(results || []);
  const fired = [];
  if (s.sessions >= h.minSessions) {
    if (s.errorFree < h.errorFreeMin) fired.push({ rule: "field-error-free", label: `Only ${Math.round(s.errorFree * 100)}% of visits were error-free (target ${h.errorFreeMin * 100}%)`, numbers: s });
    if (s.crashRate > h.crashRateMax) fired.push({ rule: "field-crash-rate", label: `${Math.round(s.crashRate * 100)}% of visits crashed (limit ${h.crashRateMax * 100}%)`, numbers: s });
  }
  const out = [];
  for (const f of fired) {
    // once per cooldown: a problem that persists is filed again a cooldown later, not every run
    if (!(await claim(b.db, `health:${cfg.app}:${f.rule}`, nowIso(nowMs), nowIso(nowMs - h.cooldownDays * 864e5)))) continue;
    out.push({ ...f, ...(await fileHealth(env, b, cfg, { ...f, build: `field-${nowIso(nowMs).slice(0, 10)}`, scope: "field" })) });
  }
  return { stats: s, filed: out };
}
