// 0.4.0: one box, and a send mode per detail (always, with a report, a box ticked or not, never), with per-report opt-in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { d1 } from "./d1.js";
import { createFieldreport, defineConfig } from "../src/worker/index.js";
import { clientConfig, reportAllow } from "../src/config.js";

const ORIGIN = "https://site.test";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";
function setup(config = {}) {
  const env = { FR_DB: d1() };
  const fr = createFieldreport(defineConfig({ app: "site", ...config }), {});
  const call = async (path, body, country = "CA") => {
    const r = new Request(ORIGIN + path, { method: body ? "POST" : "GET", headers: { "user-agent": UA, ...(body ? { "content-type": "application/json", origin: ORIGIN } : {}) }, body: body ? JSON.stringify(body) : undefined });
    Object.defineProperty(r, "cf", { value: { country } });
    const res = await fr.handle(r, env, null); return { status: res.status, body: await res.json() };
  };
  const doc = async (id) => JSON.parse((await env.FR_DB.prepare("SELECT doc FROM fr_reports WHERE id = ?1").bind(id).first()).doc);
  const row = (id) => env.FR_DB.prepare("SELECT device_id FROM fr_reports WHERE id = ?1").bind(id).first();
  return { call, doc, row, env };
}
const full = { state: { view: "map" }, visit: { entry: "/", pages: [{ path: "/", s: 0, depth: 50 }] }, deviceId: "d" + "a".repeat(24), context: { load: { ttfbMs: 100 }, spans: { render: { n: 3, p50: 4 } } } };

test("details: modes validate; old configs keep their meaning", () => {
  assert.throws(() => defineConfig({ app: "x", collect: { state: "sometimes" } }), /collect.state/);
  assert.throws(() => defineConfig({ app: "x", collect: { reading: "on" } }), /collect.reading/);
  assert.equal(defineConfig({ app: "x", collect: { telemetry: "always" } }).collect.telemetry, true);
  const c = defineConfig({ app: "x" });
  assert.equal(c.ui.offerDetails, false); assert.equal(c.ui.prompt, "");
  assert.deepEqual(clientConfig(c, { country: "DE" }).optIn, [], "no boxes for consent-off details unless offered");
  assert.deepEqual(clientConfig(defineConfig({ app: "x", ui: { offerDetails: true } }), { country: "DE" }).optIn, ["device", "telemetry"]);
  assert.deepEqual(clientConfig(defineConfig({ app: "x", ui: { offerDetails: true } }), { country: "US" }).optIn, [], "nothing to offer where nothing needs consent");
});

test("details: report sends with every report, on/off only when ticked, false never", async () => {
  const { call, doc } = setup({ preset: "minimal", collect: { state: "report", visit: "off", perf: "on", telemetry: false } });
  const a = await call("/fr/report", { kind: "feedback", text: "hi", ...full });
  const da = await doc(a.body.id);
  assert.deepEqual(da.state, { view: "map" }, "report: always with a report");
  assert.equal(da.visit, undefined, "off and not ticked");
  assert.equal(da.context.spans, undefined, "on but unticked by the reader");
  assert.equal(da.context.load, undefined, "false: never");
  const b = await call("/fr/report", { kind: "feedback", text: "hi", details: ["visit", "perf", "telemetry", "nonsense"], ...full });
  const db = await doc(b.body.id);
  assert.equal(db.visit.entry, "/"); assert.ok(db.context.spans.render);
  assert.equal(db.context.load, undefined, "ticking can't turn on what the site never collects");
  assert.deepEqual(db.details, ["visit", "perf", "telemetry"]);
});

test("details: report-only telemetry is refused in the background; crashes carry only background details", async () => {
  const { call, doc } = setup({ preset: "standard", collect: { telemetry: "report", state: "report" } });
  assert.equal((await call("/fr/tel", { v: 1, sessionId: "s".repeat(12), context: {} })).body.stored, false);
  const c = await call("/fr/report", { kind: "crash", text: "boom", ...full });
  const dc = await doc(c.body.id);
  assert.equal(dc.state, undefined); assert.equal(dc.context.load, undefined);
  const r = await call("/fr/report", { kind: "bug", text: "x", ...full });
  assert.ok((await doc(r.body.id)).context.load, "with a report it goes");
});

test("details: with offerDetails, a reader where consent is needed can add a detail to one report", async () => {
  const { call, doc, row } = setup({ preset: "standard", ui: { offerDetails: true } });
  const a = await call("/fr/report", { kind: "feedback", text: "x", ...full }, "DE");
  assert.equal((await doc(a.body.id)).context.load, undefined); assert.equal((await row(a.body.id)).device_id, "");
  const b = await call("/fr/report", { kind: "feedback", text: "x", details: ["telemetry", "device"], ...full }, "DE");
  assert.ok((await doc(b.body.id)).context.load); assert.equal((await row(b.body.id)).device_id, full.deviceId);
  assert.equal((await call("/fr/tel", { v: 1, sessionId: "s".repeat(12), context: {} }, "DE")).body.stored, false, "no background collection");
  const off = setup({ preset: "standard" });
  const c = await off.call("/fr/report", { kind: "feedback", text: "x", details: ["telemetry"], ...full }, "DE");
  assert.equal((await off.doc(c.body.id)).context.load, undefined, "without offerDetails a tick can't override consent");
});

test("details: reportAllow is the single rule", () => {
  const allow = { screenshot: "ask", visit: true, state: "report", device: false, telemetry: "on", perf: "off" };
  assert.deepEqual(reportAllow(allow, ["device"], ["device", "telemetry"], true), { screenshot: "ask", visit: true, state: true, device: true, telemetry: true, perf: false });
  assert.deepEqual(reportAllow(allow, ["device"], ["device", "telemetry"], false), { screenshot: "ask", visit: true, state: false, device: false, telemetry: false, perf: false });
});
