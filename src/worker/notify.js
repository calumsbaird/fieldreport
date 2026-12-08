// Wakes whoever triages: a POST to a webhook (env[cfg.notify.urlEnv], optional Bearer env[cfg.notify.tokenEnv]) when a
// report arrives. At most one call per cfg.notify.debounceSec across the database (fr_kv row "notify"); whoever is woken
// reads the whole queue, so nothing is lost inside the window. The body carries ids only, never report text.
// Works with any https endpoint: a Slack/Discord-style relay, a GitHub repository_dispatch proxy, or an agent's trigger URL.
import { claim } from "./store.js";
import { nowIso } from "./http.js";

export async function notify(env, b, cfg, { app, id, kind, source, reason }, nowMs = Date.now(), fetchImpl = globalThis.fetch) {
  const url = typeof env[cfg.notify.urlEnv] === "string" ? env[cfg.notify.urlEnv] : "";
  if (!/^https:\/\//.test(url)) return "off";
  const now = nowIso(nowMs);
  if (!(await claim(b.db, "notify", now, nowIso(nowMs - cfg.notify.debounceSec * 1000)))) return "debounced";
  const token = typeof env[cfg.notify.tokenEnv] === "string" ? env[cfg.notify.tokenEnv] : "";
  const text = `fieldreport: ${reason} ${id} (${kind}, ${source}, app ${app}) at ${now}`;
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ text, app, id, kind, source, reason, at: now }),
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) return "sent";
    await retrySoon(b, cfg, nowMs);
    return `failed ${res.status}`;
  } catch (e) {
    await retrySoon(b, cfg, nowMs);
    return `failed ${String(e?.name || "error").slice(0, 40)}`;
  }
}

/** Nothing got through: shrink the window to 30 s so the next report retries soon. */
async function retrySoon(b, cfg, nowMs) {
  await b.db.prepare("UPDATE fr_kv SET at = ?1 WHERE k = 'notify'").bind(nowIso(nowMs - cfg.notify.debounceSec * 1000 + 30000)).run();
}
