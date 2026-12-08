// Tier 0: a scriptless request log. withFieldreport() times every request its Worker answers and adds it to a per-minute
// counter row (app, minute, path, status class, country, bot). No IP, no user agent, no cookies. Paths are normalised:
// query strings dropped, id-like segments become ":id", so the table stays small.
// Note: requests that Cloudflare serves straight from static assets never reach the Worker; set
// assets.run_worker_first (wrangler.jsonc) for the paths you want counted.
import { country, isTest } from "./http.js";

export function normalisePath(p) {
  return String(p || "/").split("?")[0].split("/").map((s) =>
    /^[0-9]+$/.test(s) || /^[0-9a-f]{8,}$/i.test(s) || /^[0-9a-f-]{32,36}$/i.test(s) || (s.length > 24 && /\d/.test(s)) ? ":id" : s,
  ).join("/").slice(0, 120) || "/";
}

export function shouldLog(cfg, path) {
  const r = cfg.requests;
  if (!cfg.collect.requests || !(r.sample > 0)) return false;
  if (path.startsWith(cfg.base + "/") || r.skip.some((s) => path.startsWith(s))) return false;
  return r.sample >= 1 || Math.random() < r.sample;
}

export async function logRequest(db, cfg, request, status, ms, nowMs = Date.now()) {
  const url = new URL(request.url);
  const minute = new Date(nowMs).toISOString().slice(0, 16);
  const w = cfg.requests.sample >= 1 ? 1 : Math.round(1 / cfg.requests.sample); // scale sampled rows back up
  await db.prepare(
    "INSERT INTO fr_requests (app, minute, path, status, country, bot, n, ms_sum, ms_max) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) " +
    "ON CONFLICT(app, minute, path, status, country, bot) DO UPDATE SET n = n + ?7, ms_sum = ms_sum + ?8, ms_max = MAX(ms_max, ?9)",
  ).bind(cfg.app, minute, normalisePath(url.pathname), Math.floor(status / 100), country(request), isTest(request.headers.get("user-agent")) ? 1 : 0, w, Math.round(ms) * w, Math.round(ms)).run();
}
