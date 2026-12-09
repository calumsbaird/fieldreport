// D1 (and optional R2) access. Binding names: env.FR_DB (D1, required), env.FR_BUCKET (R2, optional: screenshots).
// Override with createFieldreport(config, { db: (env) => env.MY_DB, bucket: (env) => env.MY_BUCKET }).

export const STAGES = ["received", "backlog", "working", "pr", "shipped", "reopened", "closed"];

export function bindings(env, hooks = {}) {
  const db = hooks.db ? hooks.db(env) : env.FR_DB;
  if (!db) throw new Error("fieldreport: no D1 binding (add FR_DB to wrangler.jsonc, or pass hooks.db)");
  const bucket = hooks.bucket ? hooks.bucket(env) : env.FR_BUCKET || null;
  return { db, bucket };
}

/** Stores a screenshot data URL: in R2 when a bucket is bound (key returned), else inline in D1 (data URL returned). */
export async function putShot(b, app, id, dataUrl) {
  if (!dataUrl) return { shot: null, shot_key: null };
  if (!b.bucket) return { shot: dataUrl, shot_key: null };
  const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(dataUrl);
  const bin = atob(m[2]); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const key = `fr/${app}/${id}.${m[1].split("/")[1]}`;
  await b.bucket.put(key, bytes, { httpMetadata: { contentType: m[1] } });
  return { shot: null, shot_key: key };
}

/** Stores a page snapshot (HTML) in R2 and returns its key. */
export async function putSnapshot(b, app, id, html) {
  const key = `fr/${app}/${id}.html`;
  await b.bucket.put(key, html, { httpMetadata: { contentType: "text/html; charset=utf-8" } });
  return key;
}

/**
 * A page snapshot as a Response, locked down: a CSP sandbox (no scripts, no same-origin access, no forms), so the copy can
 * load the site's styles and images but can never act. Framed only by the ops page itself.
 */
export async function getSnapshot(b, key) {
  if (!key || !b.bucket) return null;
  const o = await b.bucket.get(key);
  if (!o) return null;
  return new Response(o.body, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "referrer-policy": "no-referrer",
    "content-security-policy": "sandbox; script-src 'none'; object-src 'none'; form-action 'none'; base-uri *; frame-ancestors 'self'", "x-content-type-options": "nosniff" } });
}

/** The screenshot as a Response (private, no-store) or null. */
export async function getShot(b, row) {
  if (row?.shot_key && b.bucket) {
    const o = await b.bucket.get(row.shot_key);
    return o ? new Response(o.body, { headers: { "content-type": o.httpMetadata?.contentType || "image/jpeg", "cache-control": "private, no-store" } }) : null;
  }
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(row?.shot || "");
  if (!m) return null;
  const bin = atob(m[2]); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Response(bytes, { headers: { "content-type": m[1], "cache-control": "private, no-store" } });
}

export async function deleteShots(b, keys) {
  if (b.bucket && keys.length) await b.bucket.delete(keys);
}

/** A report's thread: { stage, events }. Stage = the newest non-empty stage not written by the reporter (none = received). */
export async function thread(db, id, max = 100) {
  const { results } = await db.prepare("SELECT stage, text, ref, by, created_at FROM fr_events WHERE report_id = ?1 ORDER BY id LIMIT ?2").bind(id, max).all();
  const events = (results || []).map((e) => ({ stage: STAGES.includes(e.stage) ? e.stage : "", text: String(e.text || "").slice(0, 2000), ref: String(e.ref || "").slice(0, 300), by: e.by, at: e.created_at }));
  const stage = events.reduce((s, e) => (e.stage && e.by !== "reporter" ? e.stage : s), "received");
  return { stage, events };
}

export async function addEvent(db, id, { stage = "", text = "", ref = "", by = "agent" }, at = new Date().toISOString()) {
  await db.prepare("INSERT INTO fr_events (report_id, stage, text, ref, by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
    .bind(id, STAGES.includes(stage) ? stage : "", String(text).slice(0, 2000), String(ref).slice(0, 300), by, at).run();
  await db.prepare("UPDATE fr_reports SET updated_at = ?2 WHERE id = ?1").bind(id, at).run();
}

/** Small key/value rows (debounce, cooldowns). claim() returns true when the key was older than cutoff (and takes it). */
export async function claim(db, k, nowIso, cutoffIso, v = "") {
  const r = await db.prepare("INSERT INTO fr_kv (k, v, at) VALUES (?1, ?3, ?2) ON CONFLICT(k) DO UPDATE SET at = ?2, v = ?3 WHERE at < ?4")
    .bind(k, nowIso, v, cutoffIso).run();
  return !!r?.meta?.changes;
}
