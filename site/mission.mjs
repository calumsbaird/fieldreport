// Renders MISSION.md as cards: problems slide sideways (each with a small diagram), assumptions and constraints
// are a card grid, and each goal is a card with its objectives on it. Planned goals and objectives are greyed
// and badged. MISSION.md stays plain markdown so it reads the same on GitHub and to agents.
import { marked } from "marked";

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const inline = (s) => marked.parseInline(s.trim());
const slug = (t) => t.replace(/<[^>]+>/g, "").toLowerCase().replace(/&[a-z]+;/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// Small diagrams for the problem cards: viewBox 220x110, the shared svg.arch classes.
const A = (n) => `<defs><marker id="pa-${n}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path class="am" d="M0 0L10 5L0 10z"/></marker><marker id="ph-${n}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path class="ah" d="M0 0L10 5L0 10z"/></marker></defs>`;
const t = (x, y, s, c = "ns", a = "middle") => `<text class="${c}" x="${x}" y="${y}" text-anchor="${a}">${s}</text>`;
const DIAGRAMS = {
  context: `<rect class="nb" x="10" y="30" width="80" height="40" rx="14"/>${t(50, 54, "“It broke”", "nt")}
<path class="em" d="M90 50H118" marker-end="url(#pa)"/>
${["page?", "build?", "device?", "screenshot?"].map((s, i) => `<rect class="no" x="124" y="${6 + i * 25}" width="86" height="20" rx="4"/>${t(167, 20 + i * 25, s)}`).join("")}`,
  apart: `<rect class="nm" x="4" y="30" width="92" height="44" rx="6"/>${t(50, 50, "Reports", "nt")}${t(50, 64, "what went wrong")}
<rect class="nm" x="124" y="30" width="92" height="44" rx="6"/>${t(170, 50, "Analytics", "nt")}${t(170, 64, "what people did")}
<path class="eh" d="M96 52H124"/>${t(110, 44, "?", "nt")}${t(110, 96, "no shared visit")}`,
  depth: `<rect class="nf" x="10" y="6" width="80" height="98" rx="4"/>
${[[100, "intro"], [60, "section 2"], [22, "section 3"]].map(([p, s], i) => `<rect class="nf" x="16" y="${14 + i * 30}" width="68" height="22" rx="2"/>${t(50, 29 + i * 30, s)}<rect class="nm" x="100" y="${16 + i * 30}" width="${p * 0.8}" height="18" rx="3"/>${t(106 + p * 0.8, 29 + i * 30, p + "%", "ns", "start")}`).join("")}`,
  paraphrase: `<rect class="nf" x="10" y="10" width="110" height="60" rx="4"/>
<path class="nf" d="M18 24H112M18 38H60M18 52H104"/><rect class="nh" x="60" y="32" width="46" height="12" rx="2"/>
<rect class="nb" x="96" y="78" width="118" height="26" rx="12"/>${t(155, 95, "“a bit near the top…”")}
<path class="eh" d="M140 76L110 50" marker-end="url(#ph)"/>${t(170, 40, "which bit?", "nt")}`,
  crash: `<rect class="nm" x="20" y="8" width="52" height="94" rx="10"/><path class="eh" d="M34 40L58 64M58 40L34 64"/>
${t(46, 86, "old phone")}<rect class="nm" x="100" y="20" width="110" height="34" rx="6"/>${t(155, 41, "your test devices", "nt")}
${t(155, 80, "crash never seen")}`,
  void: `<rect class="nb" x="10" y="34" width="66" height="40" rx="6"/>${t(43, 58, "Reader", "nt")}
<path class="em" d="M76 54H140" marker-end="url(#pa)"/><rect class="nm" x="144" y="34" width="66" height="40" rx="6"/>${t(177, 58, "Inbox", "nt")}
<path class="eh" d="M177 74V96H43V78"/>${t(110, 106, "no answer, wait not measured")}`,
  deploy: `<path class="nf" d="M14 92H210M14 10V92"/><path class="em" d="M14 82L80 80L110 78"/><path class="eh" d="M110 78L130 28L210 24"/>
<path class="nf" d="M110 10V92" stroke-dasharray="3 3"/>${t(112, 104, "deploy")}${t(170, 18, "errors")}${t(60, 70, "quiet")}`,
  drift: `<rect class="nm" x="80" y="6" width="60" height="28" rx="6"/>${t(110, 24, "kit", "nt")}
${[[10, "copy A"], [80, "copy B"], [150, "copy C"]].map(([x, s], i) => `<path class="${i === 1 ? "em" : "eh"}" d="M110 34L${x + 30} 66"${i === 1 ? ' marker-end="url(#pa)"' : ""}/><rect class="no" x="${x}" y="70" width="60" height="28" rx="6"/>${t(x + 30, 88, s)}`).join("")}`,
};
const diagram = (name, label) => DIAGRAMS[name] ? `<svg class="arch" viewBox="0 0 220 110" role="img" aria-label="${esc(label)}">${A(name)}${DIAGRAMS[name].replace(/url\(#p([ah])\)/g, `url(#p$1-${name})`)}</svg>` : "";

// "### Title\nbody" blocks of one section
const items = (body) => body.split(/^### /m).slice(1).map((b) => { const [title, ...rest] = b.split("\n"); return { title: title.trim(), lines: rest }; });
const PLANNED = /\s*\*\(planned\)\*\s*$/;
const badge = (s) => `<span class="badge ${s}">${s === "partly" ? "Partly built" : s[0].toUpperCase() + s.slice(1)}</span>`;

function problems(body) {
  const cards = items(body).map(({ title, lines }) => {
    const d = (lines.join("\n").match(/<!-- diagram: (\w+) -->/) || [])[1];
    const text = lines.filter((l) => l.trim() && !l.startsWith("<!--")).join(" ");
    return `<li class="slide">${diagram(d, title)}<h3 id="${slug(title)}">${inline(title)}</h3><p>${inline(text)}</p></li>`;
  });
  return `<div class="slides" data-slides><ol>${cards.join("")}</ol><div class="slidenav"><button type="button" data-dir="-1" aria-label="Previous problem">‹</button><span class="count" aria-live="polite"></span><button type="button" data-dir="1" aria-label="Next problem">›</button></div></div>`;
}

function constraints(body) {
  const cards = items(body).map(({ title, lines }) => {
    const raw = lines.filter((l) => l.trim()).join(" ");
    const kind = (raw.match(/^\*(Constraint|Assumption)\.\*\s*/) || [])[1] || "";
    return `<div class="ccard ${kind.toLowerCase()}">${kind ? `<span class="tag">${kind}</span>` : ""}<h3 id="${slug(title)}">${inline(title)}</h3><p>${inline(raw.replace(/^\*(Constraint|Assumption)\.\*\s*/, ""))}</p></div>`;
  });
  return `<div class="cgrid">${cards.join("")}</div>`;
}

function goals(body) {
  const intro = body.split(/^### /m)[0].trim();
  const cards = items(body).map(({ title, lines }) => {
    const status = ((lines.find((l) => /^Status:/.test(l)) || "Status: shipped").split(":")[1] || "").trim().toLowerCase();
    const measure = (lines.find((l) => /^Measure:/.test(l)) || "").replace(/^Measure:\s*/, "");
    const objs = lines.filter((l) => /^- /.test(l)).map((l) => {
      const planned = PLANNED.test(l), s = l.slice(2).replace(PLANNED, "");
      return `<li${planned ? ' class="planned"' : ""}>${inline(s)}${planned ? " " + badge("planned") : ""}</li>`;
    });
    const [, num, name] = title.match(/^(G\d+)\.\s*(.*)$/) || [, "", title];
    return `<article class="goal ${status}" id="${slug(title)}"><header><span class="gnum">${esc(num)}</span>${status !== "shipped" ? badge(status) : ""}</header><h3>${inline(name)}</h3>${measure ? `<p class="measure"><span>Measure</span> ${inline(measure)}</p>` : ""}${objs.length ? `<ul>${objs.join("")}</ul>` : ""}</article>`;
  });
  return (intro ? marked.parse(intro) : "") + `<div class="goals">${cards.join("")}</div>`;
}

const SECTIONS = { "Problems": problems, "Assumptions and constraints": constraints, "Goals and objectives": goals };

/** MISSION.md -> HTML for the site. Sections not named above render as plain markdown. */
export function missionHtml(md) {
  const [head, ...parts] = md.split(/^## /m);
  return marked.parse(head) + parts.map((p) => {
    const [title, ...rest] = p.split("\n"), body = rest.join("\n"), f = SECTIONS[title.trim()];
    return `<h2 id="${slug(title)}">${esc(title.trim())}</h2>\n` + (f ? f(body) : marked.parse(body));
  }).join("\n");
}

export const MISSION_CSS = `
.slides{margin:8px 0 28px}
.slides ol{list-style:none;margin:0;padding:2px 2px 12px;display:flex;gap:14px;overflow-x:auto;scroll-snap-type:x mandatory;scroll-padding:0 2px;overscroll-behavior-x:contain;scrollbar-width:thin}
.slide{flex:0 0 min(19rem,84%);scroll-snap-align:start;border:1px solid var(--line);border-radius:10px;padding:14px 16px 16px;background:var(--bg);max-width:none}
.slide svg{max-width:15rem;margin:0 auto 6px}
.slide h3{margin:6px 0 4px;font-size:1rem}
.slide p{margin:0;font-size:0.9375rem;line-height:1.5;color:var(--mute)}
.slidenav{display:flex;align-items:center;gap:10px;margin-top:4px}
.slidenav button{font:500 1.125rem/1 Inter,system-ui,sans-serif;width:36px;height:36px;border-radius:999px;border:1px solid var(--line);background:none;color:var(--ink);cursor:pointer}
.slidenav button:hover{border-color:var(--mute)}.slidenav button:disabled{opacity:.35;cursor:default}
.slidenav .count{font-size:0.8125rem;color:var(--mute);font-variant-numeric:tabular-nums}
.cgrid,.goals{display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:14px;margin:12px 0 28px}
.goals{grid-template-columns:repeat(auto-fill,minmax(18rem,1fr))}
.ccard,.goal{border:1px solid var(--line);border-radius:10px;padding:14px 16px}
.ccard h3,.goal h3{margin:4px 0 6px;font-size:1rem}
.ccard p{margin:0;font-size:0.9375rem;line-height:1.5;color:var(--mute)}
.tag,.badge,.gnum{display:inline-block;font:500 0.6875rem/1 Inter,system-ui,sans-serif;letter-spacing:.05em;text-transform:uppercase;padding:4px 7px;border-radius:999px}
.ccard.constraint .tag{background:color-mix(in srgb,var(--hum) 14%,transparent);color:var(--hum)}
.ccard.assumption .tag{background:color-mix(in srgb,var(--mac) 14%,transparent);color:var(--mac)}
.goal header{display:flex;align-items:center;gap:8px}
.gnum{padding-left:0;color:var(--mac);font-size:0.8125rem}
.goal .measure{margin:0 0 8px;font-size:0.875rem;line-height:1.45}
.goal .measure span{display:block;font-size:0.6875rem;font-weight:500;letter-spacing:.05em;text-transform:uppercase;color:var(--mute);margin-bottom:2px}
.goal ul{margin:0;padding-left:1.1em;font-size:0.875rem;line-height:1.45}.goal li{margin:3px 0}
.badge{border:1px dashed var(--mute);color:var(--mute);vertical-align:1px}
.goal li.planned{color:var(--mute)}.goal li .badge{font-size:0.625rem;padding:2px 5px}
.goal.planned{border-style:dashed;background:var(--panel)}
.goal.planned h3,.goal.planned .measure,.goal.planned li{color:var(--mute)}
.goal.planned .gnum{color:var(--mute)}`;

// Carousel buttons: scroll one card; the counter follows the scroll position.
export const MISSION_JS = `<script>for(const s of document.querySelectorAll("[data-slides]")){const ol=s.querySelector("ol"),c=s.querySelector(".count"),[p,n]=s.querySelectorAll("button"),k=ol.children.length;
const w=()=>ol.children[0].getBoundingClientRect().width+14,at=()=>Math.round(ol.scrollLeft/w());
const up=()=>{const i=Math.min(at(),k-1);c.textContent=(i+1)+" of "+k;p.disabled=ol.scrollLeft<4;n.disabled=ol.scrollLeft+ol.clientWidth>=ol.scrollWidth-4};
s.addEventListener("click",(e)=>{const b=e.target.closest("button[data-dir]");if(b)ol.scrollBy({left:w()*+b.dataset.dir,behavior:matchMedia("(prefers-reduced-motion:reduce)").matches?"auto":"smooth"})});
ol.addEventListener("scroll",up,{passive:true});addEventListener("resize",up);up()}</script>`;
