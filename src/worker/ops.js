// Ops pages: server-rendered, no client script, behind Cloudflare Access (config.ops.accessTeam + accessAud).
//   {ops}            reports (filters: kind, source), stage, count
//   {ops}/r/<id>     one report: text, context, screenshot, thread, and a form to add a stage or reply
//   {ops}/stats      visits, error-free share, devices, requests by status (last 7 days)
import { esc, html, err, readJson, sameOrigin, str } from "./http.js";
import { listReports, getReport } from "./api.js";
import { getShot, addEvent, STAGES } from "./store.js";
import { fieldStats } from "./health.js";

const CSS = `:root{color-scheme:light dark;--fg:#1c1b19;--bg:#faf9f6;--sub:#6b6862;--line:#e4e2dc;--chip:#efede8}
@media (prefers-color-scheme:dark){:root{--fg:#e8e6e1;--bg:#121212;--sub:#9a978f;--line:#2c2b29;--chip:#232220}}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1100px;margin:0 auto;padding:20px}a{color:inherit}nav a{margin-right:14px}h1{font-size:20px}
table{border-collapse:collapse;width:100%}td,th{border-top:1px solid var(--line);padding:6px;text-align:left;vertical-align:top}th{color:var(--sub);font-weight:600}
.chip{display:inline-block;padding:1px 8px;border-radius:99px;background:var(--chip);font-size:12px}.sub{color:var(--sub)}.wrap{overflow-x:auto}
pre{white-space:pre-wrap;background:var(--chip);padding:10px;border-radius:8px;font-size:12px}img{max-width:100%;border:1px solid var(--line);border-radius:8px}
form{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}input,select,button{font:inherit;padding:6px 8px;border-radius:6px;border:1px solid var(--line);background:transparent;color:inherit}input[name=text]{flex:1;min-width:200px}`;
const page = (title, body, cfg) => html(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · ${esc(cfg.app)} ops</title><style>${CSS}</style></head>
<body><main><nav><a href="${cfg.ops.path}">Reports</a><a href="${cfg.ops.path}/stats">Stats</a><span class="sub">${esc(cfg.app)}</span></nav>${body}</main></body></html>`);

const ago = (iso) => { const s = (Date.now() - Date.parse(iso)) / 1000; return s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`; };

export async function opsRoute(request, env, b, cfg, sub, url) {
  const P = cfg.ops.path;
  if (sub === "" || sub === "/") {
    const kind = str(url.searchParams.get("kind"), 20), source = str(url.searchParams.get("source"), 40);
    const list = await listReports(b, cfg, { kind, source, limit: 200, tests: url.searchParams.get("tests") === "1" });
    const rows = list.map((r) => `<tr><td><a href="${P}/r/${esc(r.id)}">${esc(r.text.slice(0, 140) || "(no text)")}</a></td><td><span class="chip">${esc(r.kind)}</span></td><td>${esc(r.source)}</td><td><span class="chip">${esc(r.stage)}</span>${r.last_by === "reporter" ? " ↩" : ""}</td><td>${r.count > 1 ? r.count : ""}</td><td>${esc(r.device)} ${esc(r.country)}</td><td>${esc(r.build)}</td><td class="sub">${ago(r.created_at)}</td></tr>`).join("");
    const kinds = ["", "bug", "feature", "feedback", "survey", "crash", "health", "agent"].map((k) => `<option ${k === kind ? "selected" : ""} value="${k}">${k || "all kinds"}</option>`).join("");
    return page("Reports", `<h1>Reports</h1><form method="get"><select name="kind">${kinds}</select><input name="source" placeholder="source (web, server, agent)" value="${esc(source)}"><button>Filter</button></form>
<div class="wrap"><table><tr><th>Report</th><th>Kind</th><th>Source</th><th>Stage</th><th>×</th><th>Device</th><th>Build</th><th>Age</th></tr>${rows || `<tr><td colspan="8" class="sub">No reports.</td></tr>`}</table></div>`, cfg);
  }
  if (sub === "/stats") {
    const since = new Date(Date.now() - 7 * 864e5).toISOString();
    const s = await b.db.prepare("SELECT errors, crashes, device FROM fr_sessions WHERE app = ?1 AND updated_at >= ?2 AND test = 0 AND owner = 0 LIMIT 50000").bind(cfg.app, since).all();
    const f = fieldStats(s.results || []);
    const dev = {}; for (const r of s.results || []) dev[r.device || "Other"] = (dev[r.device || "Other"] || 0) + 1;
    const q = await b.db.prepare("SELECT status, SUM(n) AS n, SUM(ms_sum) AS ms, MAX(ms_max) AS mx FROM fr_requests WHERE app = ?1 AND minute >= ?2 AND bot = 0 GROUP BY status ORDER BY status").bind(cfg.app, since.slice(0, 16)).all();
    const top = await b.db.prepare("SELECT path, SUM(n) AS n, SUM(ms_sum) / SUM(n) AS avg FROM fr_requests WHERE app = ?1 AND minute >= ?2 AND bot = 0 GROUP BY path ORDER BY n DESC LIMIT 20").bind(cfg.app, since.slice(0, 16)).all();
    const pct = (x) => (x == null ? "–" : `${Math.round(x * 1000) / 10}%`);
    return page("Stats", `<h1>Last 7 days</h1><p>Visits: <b>${f.sessions}</b> · error-free: <b>${pct(f.errorFree)}</b> · crashed: <b>${pct(f.crashRate)}</b></p>
<h2>Devices</h2><p>${Object.entries(dev).map(([k, n]) => `${esc(k)} ${n}`).join(" · ") || "–"}</p>
<h2>Requests by status</h2><table><tr><th>Status</th><th>Requests</th><th>Avg ms</th><th>Max ms</th></tr>${(q.results || []).map((r) => `<tr><td>${r.status}xx</td><td>${r.n}</td><td>${Math.round(r.ms / Math.max(r.n, 1))}</td><td>${r.mx}</td></tr>`).join("")}</table>
<h2>Top paths</h2><table><tr><th>Path</th><th>Requests</th><th>Avg ms</th></tr>${(top.results || []).map((r) => `<tr><td>${esc(r.path)}</td><td>${r.n}</td><td>${Math.round(r.avg)}</td></tr>`).join("")}</table>`, cfg);
  }
  let m = /^\/r\/([\w-]{4,64})\/shot$/.exec(sub);
  if (m) { const row = await b.db.prepare("SELECT shot, shot_key FROM fr_reports WHERE id = ?1").bind(m[1]).first(); return (await getShot(b, row)) || err(404, "no screenshot"); }
  m = /^\/r\/([\w-]{4,64})\/event$/.exec(sub);
  if (m && request.method === "POST") {
    if (!sameOrigin(request, url)) return err(403, "cross-origin request refused");
    const form = await request.formData();
    const stage = STAGES.includes(form.get("stage")) ? form.get("stage") : "";
    const text = str(form.get("text"), 2000);
    if (!(await b.db.prepare("SELECT id FROM fr_reports WHERE id = ?1 AND app = ?2").bind(m[1], cfg.app).first())) return err(404, "not found");
    if (stage || text) await addEvent(b.db, m[1], { stage, text, by: "owner" });
    return new Response(null, { status: 303, headers: { location: `${P}/r/${m[1]}` } });
  }
  m = /^\/r\/([\w-]{4,64})$/.exec(sub);
  if (m) {
    const r = await getReport(b, m[1]);
    if (!r) return err(404, "not found");
    const evs = r.events.map((e) => `<tr><td class="sub">${esc(e.at.slice(0, 16).replace("T", " "))}</td><td>${esc(e.by)}</td><td>${e.stage ? `<span class="chip">${esc(e.stage)}</span>` : ""}</td><td>${esc(e.text)} ${e.ref ? `<span class="sub">(${esc(e.ref)})</span>` : ""}</td></tr>`).join("");
    return page("Report", `<h1>${esc(r.kind)} · ${esc(r.text.slice(0, 80))}</h1>
<p><span class="chip">${esc(r.stage)}</span> ${esc(r.source)} · ${esc(r.device)} ${esc(r.country)} · build ${esc(r.build)} · ${esc(r.path)} · ${r.count > 1 ? `${r.count} times · ` : ""}<span class="sub">${esc(r.created_at)}</span>${r.test ? " · <b>test browser</b>" : ""}${r.owner ? " · owner" : ""}</p>
<pre>${esc(r.text)}</pre>${r.has_shot ? `<p><img src="${P}/r/${esc(r.id)}/shot" alt="screenshot"></p>` : ""}
<h2>Thread</h2><table>${evs || `<tr><td class="sub">No events yet.</td></tr>`}</table>
<form method="post" action="${P}/r/${esc(r.id)}/event"><select name="stage"><option value="">(message only)</option>${STAGES.map((s) => `<option>${s}</option>`).join("")}</select><input name="text" placeholder="Reply shown to the reporter"><button>Add</button></form>
<h2>Context</h2><pre>${esc(JSON.stringify(r.doc, null, 2))}</pre>`, cfg);
  }
  return err(404, "not found");
}
