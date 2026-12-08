// Small helpers shared by the Worker modules. No dependencies.

export const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra } });
export const err = (status, error) => json({ ok: false, error }, status);
export const html = (body, status = 200, extra = {}) =>
  new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer", ...extra } });

export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
export const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const idOk = (v) => typeof v === "string" && /^[\w-]{4,64}$/.test(v);
export const keyOk = (v) => typeof v === "string" && /^[\w-]{16,128}$/.test(v);
export const nowIso = (ms = Date.now()) => new Date(ms).toISOString();

/** Same-origin writes only: a request carrying a foreign Origin, or a cross-site fetch, is refused. No CORS is ever added. */
export function sameOrigin(request, url) {
  const o = request.headers.get("origin");
  if (o && o !== url.origin) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  return true;
}

/** Body as a JSON object with a hard size cap. Returns { doc } or { status, error }. text/plain is accepted (sendBeacon). */
export async function readJson(request, cap) {
  const ct = request.headers.get("content-type") || "";
  if (!/^application\/(json|[\w.+-]+\+json)\b/i.test(ct) && !/^text\/plain\b/i.test(ct)) return { status: 415, error: "expected a JSON body" };
  const len = Number(request.headers.get("content-length"));
  if (Number.isFinite(len) && len > cap) return { status: 413, error: "body too large" };
  // read the stream and stop at the cap: a chunked body has no content-length to check first
  const chunks = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > cap) { reader.cancel().catch(() => {}); return { status: 413, error: "body too large" }; }
      chunks.push(value);
    }
  }
  const buf = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { buf.set(c, at); at += c.byteLength; }
  let doc;
  try { doc = JSON.parse(new TextDecoder().decode(buf)); } catch { return { status: 400, error: "invalid JSON" }; }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return { status: 400, error: "expected a JSON object" };
  return { doc };
}

export async function sha256Hex(v) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)));
  return [...h].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time string compare (hashes first, so lengths don't leak). */
export async function safeEqual(a, b) {
  if (!a || !b) return false;
  const [x, y] = await Promise.all([sha256Hex(a), sha256Hex(b)]);
  let d = 0; for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}

/** Bearer token from the Authorization header (or X-Fieldreport-Token). */
export const bearer = (request) => (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "") || request.headers.get("x-fieldreport-token") || "";

export const cookie = (request, name) => {
  for (const c of (request.headers.get("cookie") || "").split(";")) {
    const i = c.indexOf("=");
    if (i > 0 && c.slice(0, i).trim() === name) return decodeURIComponent(c.slice(i + 1).trim());
  }
  return null;
};

/** Runs p after the response when ctx.waitUntil exists, else awaits it. Never throws. */
export function later(ctx, p) {
  const safe = Promise.resolve(p).catch(() => {});
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(safe); else return safe;
}

/** Device class from a user agent. The string itself is never stored by fieldreport. */
export function deviceClass(ua) {
  ua = String(ua || "");
  if (/iPhone|iPod/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  if (/Macintosh|Windows|X11|Linux|CrOS/.test(ua)) return "Desktop";
  return "Other";
}

/** Automated browsers and crawlers: stored, flagged test = 1, left out of stats, health and rollout judgements. */
export const BOT_UA = /HeadlessChrome|Lighthouse|Playwright|(?:bot|crawler|spider)\b|Google-InspectionTool|facebookexternalhit|Cloudflare-|curl\/|python-requests|node-fetch|undici/i;
export const isTest = (ua, webdriver) => webdriver === true || webdriver === 1 || BOT_UA.test(String(ua || ""));

export const country = (request) => { const c = request.cf?.country; return typeof c === "string" && /^[A-Za-z]{2}$/.test(c) ? c.toUpperCase() : ""; };

export const shortHash = async (v, n = 12) => (await sha256Hex(v)).slice(0, n * 2);
