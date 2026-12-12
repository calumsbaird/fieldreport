// Ops pages: server-rendered, no client script, behind Cloudflare Access (config.ops.accessTeam + accessAud).
// config.ops.apps = "self" | "*" | [names]: with more than one app, every page gets an app filter (one inbox for many sites).
//   {ops}            reports (filters: app, kind, source), stage, count
//   {ops}/r/<id>     one report: text, suggested edit, the visit, context, screenshot, thread, and a form to add a stage or reply
//   {ops}/stats      every site at a glance (several apps), or one app: visits, error-free share, devices, requests (7 days)
//   {ops}/reading    reading depth per page and section (30 days)
//   {ops}/owner      mark this browser as the owner's (config.owner.cookie), or forget it
import { esc, html, err, sameOrigin, str } from "./http.js";
import { listReports, getReport, isOwner, ownerToken } from "./api.js";
import { getShot, getSnapshot, addEvent, STAGES } from "./store.js";
import { fieldStats } from "./health.js";

const CSS = `:root{color-scheme:light dark;--fg:#1c1b19;--bg:#faf9f6;--sub:#6b6862;--line:#e4e2dc;--chip:#efede8}
@media (prefers-color-scheme:dark){:root{--fg:#e8e6e1;--bg:#121212;--sub:#9a978f;--line:#2c2b29;--chip:#232220}}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1100px;margin:0 auto;padding:20px}a{color:inherit}nav a{margin-right:14px}h1{font-size:20px}
table{border-collapse:collapse;width:100%}td,th{border-top:1px solid var(--line);padding:6px;text-align:left;vertical-align:top}th{color:var(--sub);font-weight:600}
.chip{display:inline-block;padding:1px 8px;border-radius:99px;background:var(--chip);font-size:12px}.sub{color:var(--sub)}.wrap{overflow-x:auto}
pre{white-space:pre-wrap;background:var(--chip);padding:10px;border-radius:8px;font-size:12px}img{max-width:100%;border:1px solid var(--line);border-radius:8px}
form{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}\ndel{background:#f3c9c4;color:#5a1a12;text-decoration:line-through}ins{background:#c8ecd0;color:#0f4720;text-decoration:none}@media (prefers-color-scheme:dark){del{background:#5a2620;color:#ffd9d3}ins{background:#1e4a2a;color:#d2f5dc}}\n.edit{display:grid;gap:8px}.edit div{background:var(--chip);border-radius:8px;padding:10px;white-space:pre-wrap}.bar{display:inline-block;height:8px;border-radius:4px;background:#6b8fb0;vertical-align:middle}td.n{text-align:right;font-variant-numeric:tabular-nums}h2{font-size:16px;margin-top:28px}input,select,button{font:inherit;padding:6px 8px;border-radius:6px;border:1px solid var(--line);background:transparent;color:inherit}input[name=text]{flex:1;min-width:200px}`;
const ago = (iso) => { const s = (Date.now() - Date.parse(iso)) / 1000; return s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`; };
const pct = (x) => (x == null || !Number.isFinite(x) ? "–" : `${Math.round(x * 1000) / 10}%`);
const inList = (xs) => xs.map((_, i) => `?${i + 1}`).join(",");

/** Apps this ops page may show: an array, or null for every app in the database. */
const scope = (cfg) => (cfg.ops.apps === "*" ? null : cfg.ops.apps === "self" ? [cfg.app] : cfg.ops.apps);
async function appList(b, cfg) {
  const s = scope(cfg);
  if (s) return s;
  const { results } = await b.db.prepare("SELECT app FROM fr_reports UNION SELECT app FROM fr_requests UNION SELECT app FROM fr_reading UNION SELECT app FROM fr_sessions ORDER BY app").all();
  return (results || []).map((r) => r.app);
}
const may = (cfg, app) => { const s = scope(cfg); return !s || s.includes(app); };

function page(title, body, cfg, apps = [cfg.app]) {
  const P = cfg.ops.path === "/" ? "" : cfg.ops.path;
  const nav = [["/", "Reports"], ["/stats", "Stats"], ["/reading", "Reading"], ...(cfg.owner.cookie ? [["/owner", "This browser"]] : [])]
    .map(([h, t]) => `<a href="${P}${h === "/" ? "" : h}${!P && h === "/" ? "/" : ""}">${t}</a>`).join("");
  const sub = apps.length > 1 ? `${apps.length} sites` : esc(apps[0] || cfg.app);
  return html(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · ops</title><style>${CSS}</style></head>
<body><main><nav>${nav}<span class="sub">${sub}</span></nav>${body}</main></body></html>`);
}
const appSelect = (apps, cur) => (apps.length > 1 ? `<select name="app"><option value="">all sites</option>${apps.map((a) => `<option ${a === cur ? "selected" : ""}>${esc(a)}</option>`).join("")}</select>` : "");

/** Word-level diff of an edit: the common start and end stay plain, the changed middle is struck out and inserted. */
export function editDiff(before, after) {
  const a = before.split(/(\s+)/), b = after.split(/(\s+)/);
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const pre = a.slice(0, i).join(""), post = a.slice(a.length - j).join("");
  const del = a.slice(i, a.length - j).join(""), ins = b.slice(i, b.length - j).join("");
  return `${esc(pre)}${del ? `<del>${esc(del)}</del>` : ""}${ins ? `<ins>${esc(ins)}</ins>` : ""}${esc(post)}`;
}

function visitHtml(v) {
  if (!v) return "";
  const rows = (v.pages || []).map((p) => `<tr><td>${esc(p.path)}</td><td class="n">${p.s == null ? "" : `${Math.round(p.s)} s`}</td><td class="n">${p.depth == null ? "" : `${Math.round(p.depth)}%`}</td></tr>`).join("");
  return `<h2>The visit</h2><p>Came from <b>${esc(v.referrer || "direct or unknown")}</b> · entered at ${esc(v.entry || "–")}</p>
<table><tr><th>Page</th><th class="n">At</th><th class="n">Read to</th></tr>${rows || `<tr><td colspan="3" class="sub">No pages.</td></tr>`}</table>`;
}

/** The page copy in a sandboxed frame at the reader's width, with where they had scrolled to. */
function snapHtml(P, r) {
  if (!r.has_snapshot) return "";
  const s = r.doc?.snapshot || {}, w = Math.min(Math.max(s.viewport?.[0] || 1024, 320), 1600), h = Math.min(Math.max(s.viewport?.[1] || 700, 400), 1000);
  const src = `${P}/r/${esc(r.id)}/snapshot`;
  return `<h2>The page they saw</h2><p class="sub">${w}×${h} viewport${s.scroll?.[1] ? `, scrolled ${Math.round(s.scroll[1])} px down` : ""} · <a href="${src}" target="_blank" rel="noopener">open full size</a></p>
<div class="wrap"><iframe src="${src}#fr-view" sandbox title="Page snapshot" loading="lazy" style="width:${w}px;max-width:100%;height:${h}px;border:1px solid var(--line);border-radius:8px;background:#fff"></iframe></div>`;
}

/** Load timing (config.timing) as tables: where the page load's time went, the server's own timings, the slowest files. */
export function timingHtml(t) {
  if (!t || typeof t !== "object") return "";
  const n = t.nav || {};
  const phases = [["Redirect", n.redirectMs], ["Service worker", n.workerMs], ["DNS", n.dnsMs], ["Connect", n.connectMs], ["TLS (in connect)", n.tlsMs], ["Server wait", n.waitMs],
    ["Download", n.downloadMs], ["First byte at", n.ttfbMs], ["First paint at", n.fcpMs], ["DOM ready at", n.domMs], ["Largest paint at", n.lcpMs], ["Loaded at", n.loadMs]]
    .filter(([, v]) => typeof v === "number" && v > 0);
  const ms = (v) => (typeof v === "number" ? `${Math.round(v).toLocaleString("en")} ms` : "");
  const rows = (xs) => xs.map((c) => `<tr>${c.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("");
  const server = (t.server || []).filter((x) => x.name);
  const slow = t.resources?.slow || [];
  return `<h2>Load timing</h2>${phases.length ? `<table>${rows(phases.map(([l, v]) => [esc(l), ms(v)]))}</table>` : ""}
${typeof n.transferKB === "number" ? `<p class="sub">Page ${esc(n.transferKB)} kB over the network (${esc(n.htmlKB)} kB of HTML)${n.reload ? ", a reload" : ""}${n.backForward ? ", back or forward" : ""}.</p>` : ""}
${server.length ? `<h3>Server timing</h3><table>${rows(server.map((x) => [esc(x.name), ms(x.ms), `<span class="sub">${esc(x.desc)}</span>`]))}</table>` : ""}
${slow.length ? `<h3>Slowest files</h3><p class="sub">${esc(t.resources.n)} files, ${esc(t.resources.kb)} kB.</p><table><tr><th>File</th><th>Type</th><th>Took</th><th>Started</th><th>kB</th></tr>${rows(slow.map((x) => [`<code>${esc(x.path)}</code>`, esc(x.type), ms(x.ms), ms(x.start), x.cached ? "cached" : esc(x.kb)]))}</table>` : ""}`;
}

export async function opsRoute(request, env, b, cfg, sub, url, hooks = {}) {
  const P = cfg.ops.path === "/" ? "" : cfg.ops.path;
  const apps = await appList(b, cfg);
  const pick = str(url.searchParams.get("app"), 32);
  const app = pick && apps.includes(pick) ? pick : apps.length === 1 ? apps[0] : "";
  const these = app ? [app] : apps;
  if (sub === "" || sub === "/") {
    const kind = str(url.searchParams.get("kind"), 20), source = str(url.searchParams.get("source"), 40);
    const list = these.length ? await listReports(b, cfg, { apps: these, kind, source, limit: 200, tests: url.searchParams.get("tests") === "1" }) : [];
    const multi = apps.length > 1;
    const rows = list.map((r) => `<tr><td><a href="${P}/r/${esc(r.id)}">${esc(r.text.slice(0, 140) || "(no text)")}</a></td>${multi ? `<td>${esc(r.app)}</td>` : ""}<td><span class="chip">${esc(r.kind)}</span></td><td>${esc(r.source)}</td><td><span class="chip">${esc(r.stage)}</span>${r.last_by === "reporter" ? " ↩" : ""}</td><td>${r.count > 1 ? r.count : ""}</td><td>${esc(r.device)} ${esc(r.country)}</td><td>${esc(r.build.slice(0, 8))}</td><td class="sub">${ago(r.created_at)}</td></tr>`).join("");
    const kinds = ["", "bug", "feature", "feedback", "survey", "edit", "comment", "crash", "health", "agent"].map((k) => `<option ${k === kind ? "selected" : ""} value="${k}">${k || "all kinds"}</option>`).join("");
    return page("Reports", `<h1>Reports</h1><form method="get">${appSelect(apps, app)}<select name="kind">${kinds}</select><input name="source" placeholder="source (web, server, agent)" value="${esc(source)}"><button>Filter</button></form>
<div class="wrap"><table><tr><th>Report</th>${multi ? "<th>Site</th>" : ""}<th>Kind</th><th>Source</th><th>Stage</th><th>×</th><th>Device</th><th>Build</th><th>Age</th></tr>${rows || `<tr><td colspan="9" class="sub">No reports.</td></tr>`}</table></div>`, cfg, apps);
  }
  if (sub === "/stats") {
    const since = new Date(Date.now() - 7 * 864e5).toISOString();
    if (!app && apps.length > 1) {
      // every site at a glance
      const one = async (a) => {
        const v = await b.db.prepare("SELECT COUNT(*) AS n, SUM(errors > 0) AS e FROM fr_sessions WHERE app = ?1 AND updated_at >= ?2 AND test = 0 AND owner = 0").bind(a, since).first();
        const q = await b.db.prepare("SELECT SUM(n) AS n, SUM(CASE WHEN status = 5 THEN n ELSE 0 END) AS e FROM fr_requests WHERE app = ?1 AND minute >= ?2 AND bot = 0").bind(a, since.slice(0, 16)).first();
        const r = await b.db.prepare("SELECT COUNT(*) AS n, SUM(kind = 'crash') AS c FROM fr_reports WHERE app = ?1 AND created_at >= ?2 AND test = 0").bind(a, since).first();
        const open = await b.db.prepare("SELECT COUNT(*) AS n FROM fr_reports r WHERE app = ?1 AND test = 0 AND COALESCE((SELECT e.stage FROM fr_events e WHERE e.report_id = r.id AND e.stage != '' AND e.by != 'reporter' ORDER BY e.id DESC LIMIT 1), 'received') NOT IN ('shipped', 'closed')").bind(a).first();
        return `<tr><td><a href="${P}/stats?app=${encodeURIComponent(a)}">${esc(a)}</a></td><td class="n">${q?.n || 0}</td><td class="n">${q?.n ? pct((q.e || 0) / q.n) : "–"}</td><td class="n">${v?.n || 0}</td><td class="n">${v?.n ? pct(1 - (v.e || 0) / v.n) : "–"}</td><td class="n">${r?.n || 0}</td><td class="n">${r?.c || 0}</td><td class="n"><a href="${P}/?app=${encodeURIComponent(a)}">${open?.n || 0}</a></td></tr>`;
      };
      const rows = (await Promise.all(apps.map(one))).join("");
      return page("Sites", `<h1>Every site, last 7 days</h1><div class="wrap"><table><tr><th>Site</th><th class="n">Requests</th><th class="n">5xx</th><th class="n">Visits</th><th class="n">Error-free</th><th class="n">Reports</th><th class="n">Crashes</th><th class="n">Open</th></tr>${rows || `<tr><td colspan="8" class="sub">No sites yet.</td></tr>`}</table></div>
<p class="sub">Requests come from the Worker (tier 0); visits need the telemetry category. The owner's own devices and test browsers are left out.</p>`, cfg, apps);
    }
    const a = app || cfg.app;
    const s = await b.db.prepare("SELECT errors, crashes, device FROM fr_sessions WHERE app = ?1 AND updated_at >= ?2 AND test = 0 AND owner = 0 LIMIT 50000").bind(a, since).all();
    const f = fieldStats(s.results || []);
    const dev = {}; for (const r of s.results || []) dev[r.device || "Other"] = (dev[r.device || "Other"] || 0) + 1;
    const q = await b.db.prepare("SELECT status, SUM(n) AS n, SUM(ms_sum) AS ms, MAX(ms_max) AS mx FROM fr_requests WHERE app = ?1 AND minute >= ?2 AND bot = 0 GROUP BY status ORDER BY status").bind(a, since.slice(0, 16)).all();
    const top = await b.db.prepare("SELECT path, SUM(n) AS n, SUM(ms_sum) / SUM(n) AS avg FROM fr_requests WHERE app = ?1 AND minute >= ?2 AND bot = 0 GROUP BY path ORDER BY n DESC LIMIT 20").bind(a, since.slice(0, 16)).all();
    return page("Stats", `<h1>${esc(a)}: last 7 days</h1><p>Visits: <b>${f.sessions}</b> · error-free: <b>${pct(f.errorFree)}</b> · crashed: <b>${pct(f.crashRate)}</b></p>
<h2>Devices</h2><p>${Object.entries(dev).map(([k, n]) => `${esc(k)} ${n}`).join(" · ") || "–"}</p>
<h2>Requests by status</h2><table><tr><th>Status</th><th class="n">Requests</th><th class="n">Avg ms</th><th class="n">Max ms</th></tr>${(q.results || []).map((r) => `<tr><td>${r.status}xx</td><td class="n">${r.n}</td><td class="n">${Math.round(r.ms / Math.max(r.n, 1))}</td><td class="n">${r.mx}</td></tr>`).join("")}</table>
<h2>Top paths</h2><table><tr><th>Path</th><th class="n">Requests</th><th class="n">Avg ms</th></tr>${(top.results || []).map((r) => `<tr><td>${esc(r.path)}</td><td class="n">${r.n}</td><td class="n">${Math.round(r.avg)}</td></tr>`).join("")}</table>`, cfg, apps);
  }
  if (sub === "/reading") {
    const since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
    const rows = these.length ? ((await b.db.prepare(`SELECT app, path, section, MAX(label) AS label, MIN(ord) AS ord, SUM(views) AS views, SUM(reached) AS reached, SUM(depth) AS depth, SUM(ms) AS ms FROM fr_reading WHERE day >= ?${these.length + 1} AND app IN (${inList(these)}) GROUP BY app, path, section`).bind(...these, since).all()).results || []) : [];
    const pages = new Map();
    for (const r of rows) { const k = `${r.app}\u0000${r.path}`; if (!pages.has(k)) pages.set(k, { app: r.app, path: r.path, page: null, sections: [] }); const pg = pages.get(k); if (r.section === "") pg.page = r; else pg.sections.push(r); }
    const list = [...pages.values()].filter((p) => p.page?.views).sort((x, y) => y.page.views - x.page.views).slice(0, 50);
    const body = list.map((p) => {
      const v = p.page.views;
      const secs = p.sections.sort((x, y) => x.ord - y.ord).map((x) => { const share = x.views ? x.reached / x.views : 0; return `<tr><td>${esc(x.label || x.section)}</td><td><span class="bar" style="width:${Math.round(share * 120)}px"></span> ${pct(share)}</td><td class="n">${x.reached ? `${Math.round(x.ms / x.reached / 1000)} s` : "–"}</td></tr>`; }).join("");
      return `<h2>${apps.length > 1 ? `${esc(p.app)} · ` : ""}${esc(p.path)}</h2><p class="sub">${v} views · read to ${Math.round(p.page.depth / v)}% on average · ${Math.round(p.page.ms / v / 1000)} s on the page</p>
${secs ? `<table><tr><th>Section</th><th>Reached</th><th class="n">Time while reading</th></tr>${secs}</table>` : ""}`;
    }).join("");
    return page("Reading", `<h1>Reading, last 30 days</h1><form method="get">${appSelect(apps, app)}${apps.length > 1 ? "<button>Show</button>" : ""}</form>
${body || `<p class="sub">No reading data yet. It needs the reading category on (and, in consent regions, the visitor's yes), and leaves out the owner and test browsers.</p>`}`, cfg, apps);
  }
  if (sub === "/owner") {
    const name = cfg.owner.cookie;
    if (!name) return page("This browser", `<h1>This browser</h1><p>Set <code>owner.cookie</code> in the config to mark the owner's devices.</p>`, cfg, apps);
    if (request.method === "POST") {
      if (!sameOrigin(request, url)) return err(403, "cross-origin request refused");
      const form = await request.formData();
      const secret = env?.[cfg.owner.secretEnv];
      const value = typeof secret === "string" && secret ? await ownerToken(secret) : "1";
      const forget = form.get("action") === "forget";
      const c = `${name}=${forget ? "" : value}; Path=/; Max-Age=${forget ? 0 : 400 * 86400}; SameSite=Lax; Secure; HttpOnly${cfg.owner.domain ? `; Domain=${cfg.owner.domain}` : ""}`;
      return new Response(null, { status: 303, headers: { location: `${P}/owner`, "set-cookie": c, "cache-control": "no-store" } });
    }
    const mine = await isOwner(cfg, request, env, hooks);
    const signed = typeof env?.[cfg.owner.secretEnv] === "string" && env[cfg.owner.secretEnv];
    return page("This browser", `<h1>This browser</h1><p>${mine ? "<b>Marked as yours.</b> Its visits, reports and reading are left out of counts and health rules." : "Not marked. Its visits count like anyone else's."}</p>
<p class="sub">Cookie <code>${esc(name)}</code>${cfg.owner.domain ? ` on <code>${esc(cfg.owner.domain)}</code>` : " on this host"}${signed ? ", signed with the owner secret" : ", value 1 (set the owner secret so it can't be copied)"}.</p>
<form method="post" action="${P}/owner"><button name="action" value="${mine ? "forget" : "mark"}">${mine ? "Forget this browser" : "Mark this browser as mine"}</button></form>`, cfg, apps);
  }
  let m = /^\/r\/([\w-]{4,64})\/shot$/.exec(sub);
  if (m) { const row = await b.db.prepare("SELECT app, shot, shot_key FROM fr_reports WHERE id = ?1").bind(m[1]).first(); return (row && may(cfg, row.app) && (await getShot(b, row))) || err(404, "no screenshot"); }
  m = /^\/r\/([\w-]{4,64})\/snapshot$/.exec(sub);
  if (m) { const row = await b.db.prepare("SELECT app, snap_key FROM fr_reports WHERE id = ?1").bind(m[1]).first(); return (row && may(cfg, row.app) && (await getSnapshot(b, row.snap_key))) || err(404, "no snapshot"); }
  m = /^\/r\/([\w-]{4,64})\/event$/.exec(sub);
  if (m && request.method === "POST") {
    if (!sameOrigin(request, url)) return err(403, "cross-origin request refused");
    const form = await request.formData();
    const stage = STAGES.includes(form.get("stage")) ? form.get("stage") : "";
    const text = str(form.get("text"), 2000);
    const row = await b.db.prepare("SELECT app FROM fr_reports WHERE id = ?1").bind(m[1]).first();
    if (!row || !may(cfg, row.app)) return err(404, "not found");
    if (stage || text) await addEvent(b.db, m[1], { stage, text, by: "owner" });
    return new Response(null, { status: 303, headers: { location: `${P}/r/${m[1]}` } });
  }
  m = /^\/r\/([\w-]{4,64})$/.exec(sub);
  if (m) {
    const r = await getReport(b, m[1]);
    if (!r || !may(cfg, r.app)) return err(404, "not found");
    const evs = r.events.map((e) => `<tr><td class="sub">${esc(e.at.slice(0, 16).replace("T", " "))}</td><td>${esc(e.by)}</td><td>${e.stage ? `<span class="chip">${esc(e.stage)}</span>` : ""}</td><td>${esc(e.text)} ${e.ref ? `<span class="sub">(${esc(e.ref)})</span>` : ""}</td></tr>`).join("");
    const ed = r.doc?.edit;
    const edit = ed && r.kind === "comment" ? `<h2>Comment on</h2><div class="edit">${ed.heading ? `<span class="sub">Under “${esc(ed.heading)}”</span>` : ""}<div>${esc(ed.before)}</div>${ed.context ? `<details><summary class="sub">In context</summary><div>${esc(ed.context)}</div></details>` : ""}</div>` : ed ? `<h2>Suggested edit</h2><div class="edit">${ed.heading ? `<span class="sub">Under “${esc(ed.heading)}”</span>` : ""}<div>${editDiff(ed.before, ed.after)}</div>${ed.context ? `<details><summary class="sub">In context</summary><div>${esc(ed.context)}</div></details>` : ""}</div>` : "";
    const { edit: _e, visit, analytics, ...rest } = r.doc || {};
    return page("Report", `<h1>${esc(r.kind)} · ${esc(r.text.slice(0, 80))}</h1>
<p>${apps.length > 1 ? `<b>${esc(r.app)}</b> · ` : ""}<span class="chip">${esc(r.stage)}</span> ${esc(r.source)} · ${esc(r.device)} ${esc(r.country)} · build ${esc(r.build)} · ${esc(r.path)} · ${r.count > 1 ? `${r.count} times · ` : ""}<span class="sub">${esc(r.created_at)}</span>${r.test ? " · <b>test browser</b>" : ""}${r.owner ? " · owner" : ""}</p>
<pre>${esc(r.text)}</pre>${edit}${r.has_shot ? `<p><img src="${P}/r/${esc(r.id)}/shot" alt="screenshot"></p>` : ""}${snapHtml(P, r)}
<h2>Thread</h2><table>${evs || `<tr><td class="sub">No events yet.</td></tr>`}</table>
<form method="post" action="${P}/r/${esc(r.id)}/event"><select name="stage"><option value="">(message only)</option>${STAGES.map((s) => `<option>${s}</option>`).join("")}</select><input name="text" placeholder="Reply shown to the reporter"><button>Add</button></form>
${timingHtml(rest.context?.timing)}${visitHtml(visit)}${analytics ? `<h2>Site analytics</h2><pre>${esc(JSON.stringify(analytics, null, 2))}</pre>` : ""}
<h2>Context</h2><pre>${esc(JSON.stringify(rest, null, 2))}</pre>`, cfg, apps);
  }
  return err(404, "not found");
}
