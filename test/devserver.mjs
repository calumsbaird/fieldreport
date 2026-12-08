// Runs the example site in Node against a SQLite-backed D1, for the browser tests and local poking.
//   node test/devserver.mjs [port]   ->  http://localhost:8787   (header or ?country= sets request.cf.country; default CA)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { d1, r2 } from "./d1.js";
import { withFieldreport, defineConfig } from "../src/worker/index.js";

const ROOT = new URL("../examples/basic/public/", import.meta.url).pathname;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };

export function start({ port = 8787, config = {}, bucket = false } = {}) {
  const env = { FR_DB: d1(), FR_ADMIN_TOKEN: "dev-admin-token", FR_AGENT_TOKEN: "dev-agent-token", FR_BUILD: "dev", ...(bucket ? { FR_BUCKET: r2() } : {}) };
  env.ASSETS = { fetch: async (req) => {
    const p = decodeURIComponent(new URL(req.url).pathname);
    const f = path.join(ROOT, p.endsWith("/") ? p + "index.html" : p);
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) return new Response("Not found", { status: 404 });
    return new Response(fs.readFileSync(f), { headers: { "content-type": TYPES[path.extname(f)] || "application/octet-stream" } });
  } };
  const worker = withFieldreport(defineConfig({ app: "example", privacy: { siteName: "Example", contact: "privacy@example.com" }, ui: { kinds: ["bug", "feature", "feedback"] }, ...config }), {
    fetch: (req, e) => e.ASSETS.fetch(req),
  });
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const url = `http://localhost:${server.address().port}${req.url}`;
    const r = new Request(url, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks) });
    const cookieCountry = /(?:^|;\s*)test_country=([A-Z]{2})/.exec(req.headers.cookie || "")?.[1];
    Object.defineProperty(r, "cf", { value: { country: req.headers["x-test-country"] || cookieCountry || "CA" } });
    const out = await worker.fetch(r, env, { waitUntil: () => {} });
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  });
  return new Promise((ok) => server.listen(port, () => ok({ server, env, url: `http://localhost:${server.address().port}` })));
}

if (import.meta.url === `file://${process.argv[1]}`) start({ port: Number(process.argv[2]) || 8787 }).then((s) => console.log(`fieldreport example on ${s.url}`));
