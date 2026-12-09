// fieldreport.csbaird.com: the project site, running on fieldreport itself (feedback, suggested edits, comments,
// reading depth, the visit behind each report, the generated privacy page). Static pages come from the assets binding.
// Agents get markdown: `Accept: text/markdown` on any page URL serves that page's index.md (built beside each page),
// and /llms.txt lists them.
import { withFieldreport } from "../../src/worker/index.js";
import config from "./fieldreport.config.js";

/** True when the client names text/markdown and ranks it at least as high as HTML. Browsers never name it;
 *  agents such as Claude Code send "text/markdown, text/html" and a wildcard. Wildcards count for HTML only. */
export function wantsMarkdown(accept) {
  if (!accept) return false;
  const q = (type, exact) => {
    let best = -1;
    for (const part of accept.split(",")) {
      const [t, ...ps] = part.trim().toLowerCase().split(";");
      if (t !== type && (exact || (t !== type.split("/")[0] + "/*" && t !== "*/*"))) continue;
      const qv = ps.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const v = qv ? Number(qv.slice(2)) : 1;
      best = Math.max(best, v);
    }
    return best;
  };
  const md = q("text/markdown", true);
  return md > 0 && md >= q("text/html");
}

const TYPES = { ".md": "text/markdown; charset=utf-8", ".txt": "text/plain; charset=utf-8" };

export default withFieldreport(config, {
  async fetch(request, env) {
    const url = new URL(request.url);
    const page = url.pathname === "/" || url.pathname.endsWith("/");
    if (page && (request.method === "GET" || request.method === "HEAD") && wantsMarkdown(request.headers.get("accept"))) {
      const res = await env.ASSETS.fetch(new Request(new URL(url.pathname + "index.md", url), request));
      if (res.ok) return typed(res, ".md", true); // pages without a markdown version fall through to HTML
    }
    const res = await env.ASSETS.fetch(request);
    const ext = url.pathname.endsWith(".md") ? ".md" : url.pathname === "/llms.txt" ? ".txt" : "";
    if (ext) return typed(res, ext, false);
    if (page) { const r = new Response(res.body, res); r.headers.append("vary", "Accept"); return r; }
    return res;
  },
});

function typed(res, ext, negotiated) {
  if (!res.ok) return res;
  const r = new Response(res.body, res);
  r.headers.set("content-type", TYPES[ext]);
  if (negotiated) r.headers.append("vary", "Accept");
  r.headers.set("x-robots-tag", "noindex"); // the HTML page is the one to index
  return r;
}
