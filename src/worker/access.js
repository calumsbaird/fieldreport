// Cloudflare Access check for the ops pages: verifies the Cf-Access-Jwt-Assertion header (RS256 against the team's public
// certs, aud, iss, exp, nbf). Access stops logged-out visitors at the edge; this is the second lock, so the Worker never
// serves private data to a request that skipped Access (a workers.dev URL, a new route, a misconfigured app).

const caches = new Map(); // team -> { at, keys }
let lastForced = 0;
const CERT_TTL_MS = 60 * 60 * 1000;

const b64url = (s) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
};
const parse = (s) => JSON.parse(new TextDecoder().decode(b64url(s)));

async function loadKeys(team, fetchImpl, force) {
  const c = caches.get(team);
  if (!force && c?.keys.size && Date.now() - c.at < CERT_TTL_MS) return c.keys;
  const res = await fetchImpl(`${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`certs ${res.status}`);
  const { keys = [] } = await res.json();
  const map = new Map();
  for (const jwk of keys) {
    if (jwk.kty !== "RSA" || !jwk.kid) continue;
    map.set(jwk.kid, await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
  }
  caches.set(team, { at: Date.now(), keys: map });
  return map;
}

export function resetCerts() { caches.clear(); lastForced = 0; }

/** Claims ({ email, ... }) of a valid Access token for this app, else null. team = "https://<team>.cloudflareaccess.com". */
export async function verifyAccess(request, { team, aud, fetchImpl = globalThis.fetch, nowS = Math.floor(Date.now() / 1000) }) {
  if (!team || !aud) return null;
  const token = request.headers.get("cf-access-jwt-assertion") || "";
  const parts = token.split(".");
  if (parts.length !== 3 || token.length > 8192) return null;
  let header, claims;
  try { header = parse(parts[0]); claims = parse(parts[1]); } catch { return null; }
  if (!claims || typeof claims !== "object" || header?.alg !== "RS256" || typeof header.kid !== "string") return null;
  let keys;
  try {
    keys = await loadKeys(team, fetchImpl, false);
    if (!keys.has(header.kid) && Date.now() - lastForced > 60_000) { lastForced = Date.now(); keys = await loadKeys(team, fetchImpl, true); }
  } catch { return null; }
  const key = keys.get(header.kid);
  if (!key) return null;
  let ok = false;
  try { ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`)); } catch { return null; }
  if (!ok) return null;
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!auds.includes(aud) || claims.iss !== team) return null;
  if (typeof claims.exp !== "number" || claims.exp < nowS - 30) return null;
  if (typeof claims.nbf === "number" && claims.nbf > nowS + 30) return null;
  return claims;
}
