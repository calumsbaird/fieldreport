// The fieldreport project site. pages/<name>.md -> dist/<name>/index.html; pages/index.md -> dist/index.html.
// The Mission page is ../MISSION.md, so the site and the repository can never disagree.
// Every page is one continuous document (no section snapping).
// Usage: cd site && npm ci && npm run build   (one dev dependency: marked)
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, existsSync } from "node:fs";
import { marked } from "marked";

const PAGES = [
  ["mission", "Mission", "../MISSION.md"],
  ["how-it-works", "How it works"],
  ["privacy-model", "Privacy"],
  ["roadmap", "Roadmap"],
];
const OUT = "dist";
const SITE = "https://fieldreport.csbaird.com";
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const THEME = `<button type="button" class="theme" aria-label="Toggle light and dark mode" title="Light / dark"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M8 1.5a6.5 6.5 0 0 1 0 13z" fill="currentColor"/></svg></button><script>{const r=document.documentElement,k='theme',t=localStorage.getItem(k);if(t)r.dataset.theme=t;document.currentScript.previousElementSibling.onclick=()=>{const d=r.dataset.theme?r.dataset.theme==='dark':matchMedia('(prefers-color-scheme:dark)').matches;r.dataset.theme=d?'light':'dark';localStorage.setItem(k,r.dataset.theme)}}</script>`;
const FOOTER = `<footer class="site"><div><span>© 2026 <a href="https://csbaird.com/">csbaird.com</a></span><span><a href="/privacy">Privacy policy</a> · Part of <a href="https://factory.csbaird.com/">the factory model</a></span></div></footer>`;
const nav = (cur, root) => `<nav class="site"><a class="brand${cur === "" ? " cur" : ""}" href="${root}">fieldreport</a>${PAGES.map(
  ([p, t]) => `<a${cur === p ? ' class="cur" aria-current="page"' : ""} href="${root}${p}/">${t}</a>`).join("")}<span class="tools">${THEME}</span></nav>`;
const CSS = readFileSync("src/page.css", "utf8") + readFileSync("src/nav.css", "utf8");

// Links written for GitHub (MISSION.md -> README.md) point at the site's own pages instead.
const relink = (md, root) => md.replace(/\]\(README\.md\)/g, `](${root}how-it-works/)`).replace(/\]\(MISSION\.md\)/g, `](${root}mission/)`);

// Tables: each cell gets its column header as data-label so narrow screens can stack rows.
function labelTables(html) {
  return html.replace(/<table>([\s\S]*?)<\/table>/g, (t, inner) => {
    const heads = [...inner.matchAll(/<th(?:\s[^>]*)?>([\s\S]*?)<\/th>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));
    const body = inner.replace(/<tr>([\s\S]*?)<\/tr>/g, (r, cells) => {
      let i = 0;
      return "<tr>" + cells.replace(/<td([^>]*)>/g, (m, a) => `<td${a} data-label="${esc(heads[i++] || "")}">`) + "</tr>";
    });
    return `<div class="tw">${"<table>" + body + "</table>"}</div>`;
  });
}

function render(file, cur, root, out) {
  const md = relink(readFileSync(file, "utf8"), root);
  const h1 = (md.match(/^# (.+)$/m) || [, "fieldreport"])[1];
  const lede = (md.match(/^> (.+)$/m) || [, ""])[1].replace(/[*_`]/g, "");
  const html = labelTables(marked.parse(md)).replace(/<h([23])>([\s\S]*?)<\/h\1>/g, (m, n, t) =>
    `<h${n} id="${t.replace(/<[^>]+>/g, "").toLowerCase().replace(/&[a-z]+;/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}">${t}</h${n}>`);
  const title = cur ? `${h1} · fieldreport` : "fieldreport: hear from every reader";
  const page = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(lede || h1)}">
<link rel="canonical" href="${SITE}/${cur ? cur + "/" : ""}">
<link rel="icon" href="${root}favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600&display=swap">
<style>${CSS}</style>
</head>
<body>
${nav(cur, root)}
<main class="wrap doc${cur ? "" : " hero"}">
${html}
</main>
${FOOTER}
<script type="module" src="/fr/client.js" data-fieldreport></script>
</body>
</html>
`;
  mkdirSync(out, { recursive: true });
  writeFileSync(`${out}/index.html`, page);
}

render("pages/index.md", "", "./", OUT);
for (const [name, , src] of PAGES) render(src || `pages/${name}.md`, name, "../", `${OUT}/${name}`);
writeFileSync(`${OUT}/favicon.svg`, readFileSync("src/favicon.svg"));
writeFileSync(`${OUT}/robots.txt`, "User-agent: *\nAllow: /\n");

// Checks: every relative link in a built page resolves to a built page.
const bad = [];
const walk = (d) => readdirSync(d, { withFileTypes: true }).forEach((e) => {
  const p = `${d}/${e.name}`;
  if (e.isDirectory()) return walk(p);
  if (!p.endsWith(".html")) return;
  for (const [, h] of readFileSync(p, "utf8").matchAll(/href="([^"#:]*\/)"/g)) {
    const t = new URL(h, `file:///${p}`).pathname.slice(1);
    if (!existsSync(`${t}index.html`)) bad.push(`${p} -> ${h}`);
  }
});
walk(OUT);
if (bad.length) { console.error("FAILED: broken links\n" + bad.join("\n")); process.exit(1); }
console.log(`built ${PAGES.length + 1} pages into ${OUT}/`);
