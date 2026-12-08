#!/usr/bin/env node
// fieldreport CLI.
//   fieldreport init [--app name] [--preset minimal|standard|max]   writes fieldreport.config.js and copies the migration
//   fieldreport check <https://site> [--base /fr]                     checks a deployed site's fieldreport routes
//   fieldreport rollout deploy|rollback|settle|status --worker W ...  gradual deploy with smoke tests and auto-revert
import fs from "node:fs";
import path from "node:path";

const [cmd, ...rest] = process.argv.slice(2);
const flag = (k, d) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : d; };

async function init() {
  const app = flag("app", path.basename(process.cwd()).toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^[^a-z]+/, "") || "site");
  const preset = flag("preset", "standard");
  if (!fs.existsSync("fieldreport.config.js")) {
    fs.writeFileSync("fieldreport.config.js", `import { defineConfig } from "fieldreport/config";

export default defineConfig({
  app: ${JSON.stringify(app)},
  preset: ${JSON.stringify(preset)},          // minimal | standard | max
  privacy: { contact: "" },          // shown on /privacy
  // ui: { position: "bottom-right", theme: "auto", label: "", kinds: ["bug", "feature", "feedback"] },
  // watch: { worker: ${JSON.stringify(app)} },  // auto-rollback a bad build (needs CF_API_TOKEN + CF_ACCOUNT_ID secrets)
  // ops: { accessTeam: "https://<team>.cloudflareaccess.com", accessAud: "<aud tag>" },
});
`);
    console.log("wrote fieldreport.config.js");
  }
  fs.mkdirSync("migrations", { recursive: true });
  const src = new URL("../migrations/", import.meta.url);
  for (const f of fs.readdirSync(src)) {
    const dest = path.join("migrations", f.startsWith("fr_") ? f : `fr_${f}`);
    if (!fs.existsSync(dest)) { fs.copyFileSync(new URL(f, src), dest); console.log(`wrote ${dest}`); }
  }
  console.log(`
Next:
  1. wrangler.jsonc: "d1_databases": [{ "binding": "FR_DB", "database_name": "<db>", "database_id": "<id>", "migrations_dir": "migrations" }],
     "triggers": { "crons": ["*/5 * * * *"] }
  2. wrangler d1 migrations apply <db> --remote
  3. Worker: export default withFieldreport(config, { fetch: ... })    (import { withFieldreport } from "fieldreport")
  4. Page:   <script type="module" src="/fr/client.js" data-fieldreport></script>
  5. fieldreport check https://your.site`);
}

async function check() {
  const site = rest.find((a) => /^https?:\/\//.test(a));
  if (!site) { console.error("usage: fieldreport check <https://site> [--base /fr]"); process.exit(2); }
  const base = flag("base", "/fr");
  const u = (p) => new URL(p, site).toString();
  let bad = 0;
  const ok = (name, pass, detail = "") => { console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`); if (!pass) bad++; };
  const get = async (p, init) => { try { const r = await fetch(u(p), init); return { r, text: await r.text() }; } catch (e) { return { r: null, text: String(e) }; } };
  let x = await get(`${base}/health`);
  ok("health", x.r?.ok, x.r ? `${x.r.status} ${x.text.slice(0, 120)}` : x.text);
  x = await get(`${base}/config.json`);
  let cfg = null; try { cfg = JSON.parse(x.text); } catch { /* reported */ }
  ok("config.json", !!cfg?.app, cfg ? `app ${cfg.app}, consent asks [${cfg.consent?.ask?.join(", ")}]` : x.text.slice(0, 120));
  x = await get(`${base}/client.js`);
  ok("client.js", x.r?.ok && /export function init/.test(x.text), `${x.text.length} bytes`);
  if (cfg?.privacyPage) { x = await get(cfg.privacyPage); ok("privacy page", x.r?.ok && /What we collect/.test(x.text)); }
  x = await get(`${base}/report`, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify({ kind: "bug", text: "cross-site check" }) });
  ok("cross-site report refused", x.r?.status === 403, String(x.r?.status));
  x = await get(`${base}/admin/reports`);
  ok("admin API closed without a token", x.r?.status === 401, String(x.r?.status));
  process.exit(bad ? 1 : 0);
}

const run = { init, check, rollout: async () => (await import("./rollout.mjs")).main(rest) }[cmd];
if (!run) { console.error("usage: fieldreport init | check <url> | rollout <deploy|rollback|settle|status> ..."); process.exit(2); }
await run();
