// The project site's Worker (site/src/worker.js): agents asking for markdown get each page's index.md.
import test from "node:test";
import assert from "node:assert/strict";
import site, { wantsMarkdown } from "../site/src/worker.js";

test("site: Accept negotiation picks markdown only when it ranks at least as high as HTML", () => {
  assert.equal(wantsMarkdown("text/markdown"), true);
  assert.equal(wantsMarkdown("text/markdown, text/html;q=0.9"), true);
  assert.equal(wantsMarkdown("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"), false, "a browser");
  assert.equal(wantsMarkdown("*/*"), false);
  assert.equal(wantsMarkdown("text/markdown, text/html, */*"), true, "Claude Code");
  assert.equal(wantsMarkdown("text/html, text/markdown;q=0.5"), false);
  assert.equal(wantsMarkdown("text/markdown;q=0"), false);
  assert.equal(wantsMarkdown(""), false);
});

test("site: a page URL serves HTML to browsers and markdown to agents, with Vary: Accept", async () => {
  const files = { "/mission/index.html": "<!DOCTYPE html><p>page", "/mission/index.md": "# Mission", "/llms.txt": "# fieldreport" };
  const env = { ASSETS: { fetch: async (r) => { let p = new URL(r.url).pathname; if (p.endsWith("/")) p += "index.html"; return p in files ? new Response(files[p], { headers: { "content-type": "text/html" } }) : new Response("nf", { status: 404 }); } } };
  const get = (path, accept) => site.fetch(new Request("https://example.test" + path, { headers: accept ? { accept } : {} }), env, { waitUntil() {} });
  const html = await get("/mission/", "text/html");
  assert.equal(await html.text(), "<!DOCTYPE html><p>page"); assert.match(html.headers.get("vary"), /Accept/);
  const md = await get("/mission/", "text/markdown");
  assert.equal(await md.text(), "# Mission"); assert.match(md.headers.get("content-type"), /^text\/markdown/); assert.match(md.headers.get("vary"), /Accept/);
  assert.match((await get("/mission/index.md")).headers.get("content-type"), /^text\/markdown/);
  assert.match((await get("/llms.txt")).headers.get("content-type"), /^text\/plain/);
  assert.equal((await get("/nope/", "text/markdown")).status, 404);
});
