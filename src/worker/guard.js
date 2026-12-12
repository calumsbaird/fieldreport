// The abuse guard (config.guard): per-visitor hourly limits, per-app daily caps, a honeypot and a minimum fill time, and
// optional Cloudflare Turnstile on reports people send. Counters live in fr_counts and expire with their window. The
// owner's devices skip it all. Nothing here stores an IP address: a visitor is a hash of it with the day and a salt.
import { err, json, sha256Hex, nowIso } from "./http.js";

const HOUR = 3600e3, DAY = 864e5;
const windowEnd = (ms, size) => nowIso(Math.floor(ms / size) * size + size);

/** Adds `by` to counter `k` (window ending `until`) and returns the new total. */
export async function bump(db, k, until, by = 1) {
  const r = await db.prepare("INSERT INTO fr_counts (k, n, until) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET n = n + ?2 RETURNING n").bind(k, by, until).first();
  return Number(r?.n ?? by);
}

/** bump, but a failure (say, migration 0004 not applied yet) counts as 0: the guard never loses a report by failing. */
async function safeBump(db, k, until, by = 1) {
  try { return await bump(db, k, until, by); } catch (e) { console.error(JSON.stringify({ fieldreport: "guard", message: String(e?.message || e).slice(0, 200) })); return 0; }
}

/** Who is asking, for counting only: a hash of the IP address, the day and the salt. */
export async function visitorKey(request, env, cfg, nowMs = Date.now()) {
  const ip = request.headers.get("cf-connecting-ip") || request.headers.get("x-real-ip") || "";
  const salt = typeof env?.[cfg.guard.saltEnv] === "string" ? env[cfg.guard.saltEnv] : "";
  return (await sha256Hex(`fieldreport-guard|${salt}|${nowIso(nowMs).slice(0, 10)}|${ip}`)).slice(0, 32);
}

const tooMany = (what, retryS) => {
  const r = err(429, what);
  r.headers.set("retry-after", String(Math.max(1, Math.ceil(retryS))));
  return r;
};

/**
 * The hourly limit for one route. Returns a 429 Response when this visitor is over it, else null.
 * route: report | tel | read | thread | myData.
 */
export async function hourly(b, cfg, env, request, route, owner, nowMs = Date.now()) {
  const g = cfg.guard;
  const limit = g.perHour[route];
  if (!g.enabled || owner || !limit) return null;
  const until = windowEnd(nowMs, HOUR);
  const n = await safeBump(b.db, `h|${cfg.app}|${route}|${until}|${await visitorKey(request, env, cfg, nowMs)}`, until);
  return n > limit ? tooMany("too many requests from this device, try again later", (Date.parse(until) - nowMs) / 1000) : null;
}

/** The app's daily cap on reports (kind "crash" counts against crashes). A 429 Response when it is reached, else null. */
export async function daily(b, cfg, kind, owner, nowMs = Date.now()) {
  const g = cfg.guard;
  if (!g.enabled || owner) return null;
  const what = kind === "crash" ? "crashes" : "reports";
  const cap = g.perDay[what];
  if (!cap) return null;
  const until = windowEnd(nowMs, DAY);
  const n = await safeBump(b.db, `d|${cfg.app}|${what}|${until.slice(0, 10)}`, until);
  return n > cap ? tooMany(`this site has taken all the ${what === "crashes" ? "crash reports" : "reports"} it can today, try again tomorrow`, (Date.parse(until) - nowMs) / 1000) : null;
}

/** Whether `bytes` more of screenshots and page copies fit in today's storage cap (and counts them when they do). */
export async function storageFits(b, cfg, bytes, owner, nowMs = Date.now()) {
  const g = cfg.guard;
  if (!g.enabled || owner || !bytes || !g.perDay.storedMB) return true;
  const until = windowEnd(nowMs, DAY);
  const k = `d|${cfg.app}|bytes|${until.slice(0, 10)}`;
  const n = await safeBump(b.db, k, until, bytes);
  if (n <= g.perDay.storedMB * 1048576) return true;
  await b.db.prepare("UPDATE fr_counts SET n = n - ?2 WHERE k = ?1").bind(k, bytes).run();
  return false;
}

/**
 * Checks on a report a person sent: the honeypot, the fill time and Turnstile. Returns null to go on, or a Response:
 * a quiet { ok: true, stored: false } for a bot (so it learns nothing), or a 403 when Turnstile fails.
 */
export async function personCheck(cfg, env, request, d, owner, fetchImpl = fetch) {
  const g = cfg.guard;
  if (!g.enabled || owner) return null;
  const quiet = () => json({ ok: true, stored: false });
  if (typeof d.hp === "string" && d.hp.trim()) return quiet();
  if (g.minFillMs && typeof d.fillMs === "number" && d.fillMs < g.minFillMs) return quiet();
  const secret = env?.[g.turnstile.secretEnv];
  if (g.turnstile.siteKey && typeof secret === "string" && secret) {
    const token = typeof d.turnstile === "string" ? d.turnstile.slice(0, 2048) : "";
    if (!token) return err(403, "verification missing, try again");
    const form = new FormData();
    form.append("secret", secret);
    form.append("response", token);
    const ip = request.headers.get("cf-connecting-ip");
    if (ip) form.append("remoteip", ip);
    let ok = false;
    try {
      const r = await fetchImpl("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
      ok = !!(await r.json())?.success;
    } catch { ok = false; }
    if (!ok) return err(403, "verification failed, try again");
  }
  return null;
}

/** Deletes counters whose window has ended (the cron). */
export async function expireCounts(db, nowMs = Date.now()) {
  const r = await db.prepare("DELETE FROM fr_counts WHERE until < ?1").bind(nowIso(nowMs)).run();
  return r?.meta?.changes ?? 0;
}
