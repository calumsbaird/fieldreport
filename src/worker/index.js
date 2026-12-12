// fieldreport for Cloudflare Workers. Two ways in:
//
//   // 1. wrap your Worker (adds the routes, the request log and the cron jobs)
//   import { withFieldreport } from "fieldreport";
//   import config from "./fieldreport.config.js";
//   export default withFieldreport(config, { async fetch(req, env, ctx) { return env.ASSETS.fetch(req); } });
//
//   // 2. call it yourself
//   const fr = createFieldreport(config, hooks);
//   const res = await fr.handle(request, env, ctx); if (res) return res;   // null = not a fieldreport route
//   // and in scheduled(): ctx.waitUntil(fr.scheduled(controller, env, ctx));
//
// hooks (code, kept out of the plain-data config): { rules: [{ id, label, check(doc) }], onReport(report, env),
//   db(env), bucket(env), build(env), owner(request, env) -> bool (the owner's devices), visit(request, env, info) -> JSON
//   (the site's own analytics for this visit, stored with each report), fetch (outgoing fetch: Turnstile checks; tests) }.
// Bindings: FR_DB (D1), optional FR_BUCKET (R2). Secrets: FR_ADMIN_TOKEN, FR_AGENT_TOKEN, FR_NOTIFY_URL/TOKEN, CF_API_TOKEN, CF_ACCOUNT_ID, FR_GUARD_SALT, FR_TURNSTILE_SECRET.
import { defineConfig, clientConfig } from "../config.js";
import { json, err, nowIso, bearer, safeEqual, country } from "./http.js";
import { bindings, deleteShots } from "./store.js";
import { apiRoute, consented } from "./api.js";
import { policyResponse } from "./policy.js";
import { opsRoute } from "./ops.js";
import { verifyAccess } from "./access.js";
import { shouldLog, logRequest } from "./requests.js";
import { fieldHealth } from "./health.js";
import { runWatch } from "./watch.js";
import { expireCounts } from "./guard.js";
import CLIENT_SOURCE from "./client-source.js";

export { defineConfig } from "../config.js";
export { judge, previousVersion } from "./watch.js";
export { VISIT_RULES } from "./health.js";

const frozen = (c) => (Object.isFrozen(c) && c.collect ? c : defineConfig(c));

export function createFieldreport(config, hooks = {}) {
  const cfg = frozen(config);
  const base = cfg.base;
  const buildOf = (env) => (hooks.build ? hooks.build(env) : env.CF_VERSION_METADATA?.id || env.FR_BUILD || "");

  const opsAuth = async (request, env) => {
    const claims = await verifyAccess(request, { team: cfg.ops.accessTeam, aud: cfg.ops.accessAud });
    return !!claims;
  };
  const adminAuth = async (request, env) =>
    (await safeEqual(bearer(request), typeof env.FR_ADMIN_TOKEN === "string" ? env.FR_ADMIN_TOKEN : "")) || (await opsAuth(request, env));

  /** A Response for fieldreport's own paths, or null. Never throws: a failure is a 500 JSON error. */
  async function handle(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    const isPolicy = cfg.privacy.page && p === cfg.privacy.page;
    const opsRoot = cfg.ops.path === "/";
    const opsBase = opsRoot ? "" : cfg.ops.path;
    const isOps = !!cfg.ops.path && (opsRoot ? !isPolicy && !p.startsWith(base + "/") : p === opsBase || p.startsWith(opsBase + "/"));
    if (!isOps && !isPolicy && !p.startsWith(base + "/")) return null;
    try {
      if (isPolicy) return request.method === "GET" || request.method === "HEAD" ? policyResponse(cfg, request, country(request)) : null;
      if (isOps) {
        if (!(await opsAuth(request, env))) return err(403, "forbidden: sign in with Cloudflare Access");
        return await opsRoute(request, env, bindings(env, hooks), cfg, p.slice(opsBase.length), url, hooks);
      }
      const sub = p.slice(base.length + 1);
      if (sub === "client.js") return new Response(CLIENT_SOURCE, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300" } });
      if (sub === "config.json") return json(clientConfig(cfg, { country: country(request), consented: consented(request), build: buildOf(env) }));
      if (sub === "health") {
        let db = false;
        try { await bindings(env, hooks).db.prepare("SELECT 1").first(); db = true; } catch { /* reported */ }
        return json({ ok: db, db, app: cfg.app, build: buildOf(env), time: nowIso() }, db ? 200 : 503);
      }
      const b = bindings(env, hooks);
      return (await apiRoute(request, env, ctx, b, cfg, hooks, sub, url, () => adminAuth(request, env))) || err(404, "not found");
    } catch (e) {
      if (hooks.onError) { try { hooks.onError(e); } catch { /* ignore */ } }
      return err(500, "server error");
    }
  }

  /** Cron work: retention deletes, field health, rollout watch. Each part runs even if another fails. */
  async function scheduled(controller, env, ctx, { nowMs = Date.now(), fetchImpl } = {}) {
    const b = bindings(env, hooks);
    const out = {};
    for (const [k, f] of [["retention", () => retention(b, cfg, nowMs)], ["health", () => fieldHealth(env, b, cfg, nowMs)], ["watch", () => runWatch(env, b, cfg, { nowMs, fetchImpl })],
      ...(cfg.guard.enabled ? [["counts", () => expireCounts(b.db, nowMs)]] : [])]) {
      try { out[k] = await f(); } catch (e) { out[k] = { error: String(e?.message || e).slice(0, 200) }; }
    }
    return out;
  }

  /** Tier 0: count one request (path, status class, ms) unless the config turns it off. */
  async function log(request, env, status, ms) {
    const p = new URL(request.url).pathname;
    if (!shouldLog(cfg, p)) return;
    try { await logRequest(bindings(env, hooks).db, cfg, request, status, ms); } catch { /* never fails a request */ }
  }

  return { config: cfg, handle, scheduled, log };
}

/** Deletes what is older than the config's retention. Returns the counts. */
export async function retention(b, cfg, nowMs = Date.now()) {
  const d = (days) => nowIso(nowMs - days * 864e5);
  const r = cfg.retentionDays, app = cfg.app;
  const shotCut = d(r.screenshots), repCut = d(r.reports);
  // screenshots first, in batches: the object goes before the row that points to it, so nothing is left behind in R2
  let shots = 0;
  for (let i = 0; i < 100; i++) {
    const rows = (await b.db.prepare("SELECT id, shot_key, snap_key FROM fr_reports WHERE app = ?1 AND (shot IS NOT NULL OR shot_key IS NOT NULL OR snap_key IS NOT NULL) AND (created_at < ?2 OR updated_at < ?3) LIMIT 500").bind(app, shotCut, repCut).all()).results || [];
    if (!rows.length) break;
    await deleteShots(b, rows.flatMap((x) => [x.shot_key, x.snap_key]).filter(Boolean));
    for (let j = 0; j < rows.length; j += 50) {
      const ids = rows.slice(j, j + 50).map((x) => x.id);
      const res = await b.db.prepare(`UPDATE fr_reports SET shot = NULL, shot_key = NULL, snap_key = NULL WHERE id IN (${ids.map((_, k) => `?${k + 1}`).join(",")})`).bind(...ids).run();
      shots += res?.meta?.changes ?? 0;
    }
  }
  await b.db.prepare("DELETE FROM fr_events WHERE report_id IN (SELECT id FROM fr_reports WHERE app = ?1 AND updated_at < ?2)").bind(app, repCut).run();
  const reports = await b.db.prepare("DELETE FROM fr_reports WHERE app = ?1 AND updated_at < ?2").bind(app, repCut).run();
  const sessions = await b.db.prepare("DELETE FROM fr_sessions WHERE app = ?1 AND updated_at < ?2").bind(app, d(r.sessions)).run();
  const requests = await b.db.prepare("DELETE FROM fr_requests WHERE app = ?1 AND minute < ?2").bind(app, d(r.requests).slice(0, 16)).run();
  const reading = await b.db.prepare("DELETE FROM fr_reading WHERE app = ?1 AND day < ?2").bind(app, d(r.sessions).slice(0, 10)).run();
  const n = (x) => x?.meta?.changes ?? 0;
  return { screenshots: shots, reports: n(reports), sessions: n(sessions), requests: n(requests), reading: n(reading) };
}

/**
 * Wraps a Worker module ({ fetch, scheduled? }) with fieldreport: its routes first, then yours; every response of yours is
 * counted in the request log; the cron runs fieldreport's jobs and then yours.
 */
export function withFieldreport(config, worker = {}, hooks = {}) {
  const fr = createFieldreport(config, hooks);
  return {
    ...worker,
    async fetch(request, env, ctx) {
      const own = await fr.handle(request, env, ctx);
      if (own) return own;
      const t0 = Date.now();
      let res;
      try { res = worker.fetch ? await worker.fetch(request, env, ctx) : env.ASSETS ? await env.ASSETS.fetch(request) : new Response("Not found", { status: 404 }); }
      catch (e) { ctx?.waitUntil?.(fr.log(request, env, 500, Date.now() - t0)); throw e; }
      const p = fr.log(request, env, res.status, Date.now() - t0);
      if (ctx?.waitUntil) ctx.waitUntil(p); else await p;
      return res;
    },
    async scheduled(controller, env, ctx) {
      const p = fr.scheduled(controller, env, ctx);
      if (ctx?.waitUntil) ctx.waitUntil(p); else await p;
      if (worker.scheduled) await worker.scheduled(controller, env, ctx);
    },
    fieldreport: fr,
  };
}
