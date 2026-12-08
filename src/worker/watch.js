// Rollout watch (runs on the Worker's cron): when the newest client build shows clearly more error visits than the builds
// before it, file one health report for that build and, if allowed, put the Worker's previous 100% version back.
// Needs config.watch.worker (the Worker script name) and, to roll back, the secrets CF_API_TOKEN (Workers Scripts Edit)
// and CF_ACCOUNT_ID. Without them it only reports. The deploy-time side (gradual rollout with smoke tests and automatic
// revert) is the CLI: `fieldreport rollout deploy` (bin/rollout.mjs).
import { nowIso, shortHash } from "./http.js";
import { fileHealth } from "./health.js";

const API = "https://api.cloudflare.com/client/v4";
const r3 = (x) => Math.round(x * 1000) / 1000;

/**
 * Verdict over visit rows [{ build, at, errors }]: { build, since, sessions, withErrors, share, base, baseSessions, bad } or null.
 * Every build first seen inside the window is judged; a bad one wins.
 */
export function judge(rows, nowMs, w) {
  const first = new Map();
  for (const r of rows) if (r.build && (!first.has(r.build) || r.at < first.get(r.build))) first.set(r.build, r.at);
  const fresh = [...first].filter(([, at]) => Date.parse(at) >= nowMs - w.windowMin * 6e4).sort((a, b) => (a[1] < b[1] ? 1 : -1));
  const vs = fresh.map(([b, at]) => judgeOne(rows, b, at, w));
  return vs.filter((v) => v.bad).sort((a, b) => b.sessions - a.sessions)[0] ?? vs[0] ?? null;
}

function judgeOne(rows, build, since, w) {
  const from = new Date(Date.parse(since) - w.baselineHours * 36e5).toISOString();
  const neu = rows.filter((r) => r.build === build), old = rows.filter((r) => r.build !== build && r.at >= from && r.at < since);
  const withErrors = neu.filter((r) => r.errors > 0).length, oldErr = old.filter((r) => r.errors > 0).length;
  const share = neu.length ? withErrors / neu.length : 0, base = old.length ? oldErr / old.length : 0;
  const bad = neu.length >= w.minSessions && old.length >= w.minSessions && withErrors >= w.minErrors && share > w.ratio * base && share > base + w.margin;
  return { build, since, sessions: neu.length, withErrors, share: r3(share), base: r3(base), baseSessions: old.length, bad };
}

/** Rollback target: the newest earlier single-version 100% deployment on another version, and when the live one first took traffic. */
export function previousVersion(deployments) {
  const [cur, ...older] = deployments ?? [];
  if (!cur || cur.versions.length !== 1) return null; // mid-rollout: the rollout CLI owns it
  const now = cur.versions[0].version_id;
  let exposed = cur.created_on;
  for (const d of older) {
    const mine = d.versions.find((x) => x.version_id === now);
    if (!mine) break;
    if (mine.percentage > 0) exposed = d.created_on;
  }
  for (const d of older) if (d.versions.length === 1 && d.versions[0].percentage === 100 && d.versions[0].version_id !== now) return { from: now, to: d.versions[0].version_id, deployedAt: exposed };
  return null;
}

export async function rollback(env, worker, v, fetchImpl = globalThis.fetch) {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return { done: false, why: "no CF_API_TOKEN / CF_ACCOUNT_ID: report only" };
  const h = { authorization: `Bearer ${env.CF_API_TOKEN}`, "content-type": "application/json" };
  const base = `${API}/accounts/${env.CF_ACCOUNT_ID}/workers/scripts/${worker}/deployments`;
  const g = await fetchImpl(base, { headers: h, signal: AbortSignal.timeout(10000) });
  if (!g.ok) throw new Error(`deployments HTTP ${g.status}`);
  const p = previousVersion((await g.json())?.result?.deployments);
  if (!p) return { done: false, why: "no earlier single-version 100% deployment" };
  // only roll back the version that shipped this build: its first traffic came shortly before the build's first visit
  const lag = Date.parse(v.since) - Date.parse(p.deployedAt);
  if (lag < -10 * 6e4 || lag > 30 * 6e4) return { done: false, why: `live version first served ${p.deployedAt}, build first seen ${v.since}: not the deploy that shipped it` };
  const r = await fetchImpl(base, { method: "POST", headers: h, body: JSON.stringify({ strategy: "percentage", versions: [{ version_id: p.to, percentage: 100 }],
    annotations: { "workers/message": `fieldreport auto-rollback: build ${v.build} errors ${v.withErrors}/${v.sessions} vs ${Math.round(v.base * 100)}%`.slice(0, 900) } }), signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`deploy HTTP ${r.status}`);
  return { done: true, from: p.from, to: p.to };
}

/**
 * Server-side evidence for a rollback: the Worker's own 5xx share since the build was first seen against the baseline
 * hours before. Visit telemetry comes from browsers and can be forged; the request log is written by the Worker itself.
 */
export async function serverErrorsRose(b, cfg, v, w) {
  const minute = (ms) => new Date(ms).toISOString().slice(0, 16);
  const since = Date.parse(v.since), q = "SELECT COALESCE(SUM(n), 0) AS n, COALESCE(SUM(CASE WHEN status = 5 THEN n ELSE 0 END), 0) AS e FROM fr_requests WHERE app = ?1 AND bot = 0 AND minute >= ?2 AND minute < ?3";
  const now = await b.db.prepare(q).bind(cfg.app, minute(since), "9999").first();
  const old = await b.db.prepare(q).bind(cfg.app, minute(since - w.baselineHours * 36e5), minute(since)).first();
  const share = now?.n ? now.e / now.n : 0, base = old?.n ? old.e / old.n : 0;
  return { rose: (now?.e || 0) >= w.minErrors && share > w.ratio * base, server5xx: now?.e || 0, share: r3(share), base: r3(base) };
}

/** The cron job for this app. Returns { verdict, filed, rollback } (or { off }). */
export async function runWatch(env, b, cfg, { nowMs = Date.now(), fetchImpl } = {}) {
  const w = cfg.watch;
  if (!w.worker) return { off: "config.watch.worker not set" };
  const since = nowIso(nowMs - (w.windowMin * 6e4 + w.baselineHours * 36e5));
  const { results } = await b.db.prepare("SELECT build, updated_at AS at, errors FROM fr_sessions WHERE app = ?1 AND updated_at >= ?2 AND test = 0 AND owner = 0 ORDER BY updated_at DESC LIMIT 20000")
    .bind(cfg.app, since).all();
  const v = judge((results || []).map((r) => ({ build: r.build || "", at: r.at, errors: Number(r.errors) || 0 })), nowMs, w);
  if (!v?.bad) return { verdict: v };
  const fp = await shortHash(`health|rollout-errors|${v.build}`);
  if (await b.db.prepare("SELECT id FROM fr_reports WHERE app = ?1 AND fingerprint = ?2").bind(cfg.app, fp).first()) return { verdict: v, filed: false }; // once per build
  let rb;
  if (!w.rollback) rb = { done: false, why: "config.watch.rollback is false" };
  else {
    const se = w.serverErrors ? await serverErrorsRose(b, cfg, v, w) : { rose: true };
    rb = se.rose ? await rollback(env, w.worker, v, fetchImpl) // throws: nothing filed, retried next run
      : { done: false, why: `the Worker's own 5xx share did not rise (${se.server5xx} errors, ${Math.round(se.share * 100)}% vs ${Math.round(se.base * 100)}%); client reports alone don't roll back` };
  }
  const label = `New build ${v.build}: ${v.withErrors}/${v.sessions} visits with errors (${Math.round(v.share * 100)}%) vs ${Math.round(v.base * 100)}% before; ${rb.done ? `rolled ${w.worker} back to ${rb.to}` : `not rolled back (${rb.why})`}`;
  const f = await fileHealth(env, b, cfg, { rule: "rollout-errors", label, build: v.build, numbers: { ...v, rollback: rb }, scope: "rollout" });
  return { verdict: v, filed: f.new, rollback: rb };
}
