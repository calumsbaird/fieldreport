#!/usr/bin/env node
// Gradual Worker rollout with smoke tests and automatic revert (from CI or a terminal). Docs: docs/rollout.md.
//   npx fieldreport rollout deploy --worker W --config wrangler.jsonc --smoke "node smoke.mjs" --stages 10,100 --bake 300
//
//   node rollout.mjs deploy   --worker W --config wrangler.jsonc [--smoke "<cmd>"] [--stages 10,100] [--bake 300]
//   node rollout.mjs rollback --worker W [--to <version-id>] [--force]
//   node rollout.mjs settle   --worker W   (after a cancelled run: a split deployment goes back to the old version)
//   node rollout.mjs status   --worker W
//
// deploy: (1) `wrangler versions upload` (secrets carry over, triggers and domains are not touched), (2) deploy the new
// version at 0% next to the live one, (3) run --smoke with CF_OVERRIDE (the Cloudflare-Workers-Version-Overrides value
// that routes a request to the new version), (4) walk --stages, baking --bake seconds at each partial stage while
// watching the new version's error rate, (5) 100%. Any failure puts the old version back at 100% and exits 1.
// Partial stages run only when the zone in CF_AFFINITY_ZONE (a zone id) has the version-affinity rule (a page and its hashed assets must
// come from one version); without it the rollout goes 0% (smoke) -> 100%.
// Env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID (optional: looked up when the token sees one account), CF_AFFINITY_ZONE
// (optional zone id; unset = no partial stages), CF_AFFINITY_ASSUMED (1 = the rule exists even if the token can't read it), GITHUB_SHA, GITHUB_STEP_SUMMARY, WRANGLER (default "wrangler").
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const API = "https://api.cloudflare.com/client/v4";
const AFFINITY_HEADER = "cloudflare-workers-version-key";

export function parseArgs(argv) {
  const [cmd, ...rest] = argv, o = { cmd };
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i].replace(/^--/, "");
    if (k === "force") o.force = true;
    else o[k] = rest[++i];
  }
  return o;
}

/** The version that serves most traffic (the stable one; during a split it is the old one at >= 50%). */
export function stableVersion(dep) {
  const vs = [...(dep?.versions ?? [])].sort((a, b) => b.percentage - a.percentage);
  return vs[0]?.version_id ?? null;
}

/** Partial stages (0 < p < 100) only with version affinity; the list always ends at 100. */
export function plan(stages, affinity) {
  const ps = String(stages ?? "100").split(",").map(Number).filter((p) => p > 0 && p <= 100);
  const out = (affinity ? ps : ps.filter((p) => p === 100));
  return out.at(-1) === 100 ? out : [...out, 100];
}

/** Rollback target: the newest earlier deployment whose stable version differs from the current one. */
export function rollbackTarget(deployments) {
  const [cur, ...older] = deployments;
  const now = stableVersion(cur);
  if ((cur?.versions ?? []).length > 1) return now; // mid-rollout: the old (bigger) version is the one to go back to
  for (const d of older) { const v = stableVersion(d); if (v && v !== now && d.versions.some((x) => x.version_id === v && x.percentage === 100)) return v; }
  return null;
}

/** New-version health from analytics: fail when >= 5 errors and the error rate is above 2%. */
export function unhealthy({ requests, errors }) { return errors >= 5 && errors / Math.max(requests, 1) > 0.02; }

const env = process.env;
const log = (...a) => console.log(...a);
const summary = (s) => { if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, s + "\n"); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cf(method, p, body, query = "") {
  const r = await fetch(`${API}${p}${query}`, {
    method, headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({ success: false, errors: [{ message: `HTTP ${r.status}` }] }));
  if (!r.ok || j.success === false) { const e = new Error(`${method} ${p}: HTTP ${r.status} ${JSON.stringify(j.errors ?? j)}`); e.status = r.status; throw e; }
  return j;
}

async function account() {
  if (env.CLOUDFLARE_ACCOUNT_ID) return;
  const r = await cf("GET", "/accounts");
  if (r.result.length !== 1) throw new Error(`the token sees ${r.result.length} accounts: set CLOUDFLARE_ACCOUNT_ID`);
  env.CLOUDFLARE_ACCOUNT_ID = r.result[0].id; // wrangler, run later, reads it from the environment too
}

async function ctx(o) {
  if (!o.worker) throw new Error("--worker is required");
  if (!env.CLOUDFLARE_API_TOKEN) throw new Error("CLOUDFLARE_API_TOKEN is required");
  await account();
  const base = `/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/scripts/${o.worker}`;
  return {
    base,
    deployments: async () => (await cf("GET", `${base}/deployments`)).result.deployments,
    deploy: async (versions, msg, force) => {
      log(`deploy ${o.worker}: ${versions.map((v) => `${v.version_id}@${v.percentage}%`).join(" ")}`);
      return cf("POST", `${base}/deployments`, { strategy: "percentage", versions, annotations: { "workers/message": msg.slice(0, 900) } }, force ? "?force=true" : "");
    },
  };
}

async function hasAffinity() {
  if (!env.CF_AFFINITY_ZONE) { log("version affinity: CF_AFFINITY_ZONE not set"); return false; }
  try {
    const r = await cf("GET", `/zones/${env.CF_AFFINITY_ZONE}/rulesets/phases/http_request_late_transform/entrypoint`);
    return (r.result.rules ?? []).some((x) => x.enabled !== false && Object.keys(x.action_parameters?.headers ?? {}).some((h) => h.toLowerCase() === AFFINITY_HEADER));
  } catch (e) {
    // The deploy token has no Zone Transform Rules Read scope (403). CF_AFFINITY_ASSUMED=1 says the rule is known to exist
    // (see docs/rollout.md, version affinity), so partial stages run.
    if (env.CF_AFFINITY_ASSUMED === "1" && (e.status === 401 || e.status === 403)) { /* a 404 still means the rule is gone */ log(`version affinity: cannot read the zone rule (${e.status ?? e.message}); CF_AFFINITY_ASSUMED=1, using partial stages`); return true; }
    log(`version affinity: cannot read the zone rule (${e.status ?? e.message}); treating it as absent`); return false;
  }
}

async function health(worker, version, since) {
  const query = `query($a:String!,$s:String!,$v:String!,$t:Time!){viewer{accounts(filter:{accountTag:$a}){workersInvocationsAdaptive(limit:100,filter:{scriptName:$s,scriptVersion:$v,datetime_geq:$t}){sum{requests errors}}}}}`;
  const r = await fetch(`${API}/graphql`, { method: "POST", headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables: { a: env.CLOUDFLARE_ACCOUNT_ID, s: worker, v: version, t: since } }) });
  const j = await r.json();
  if (j.errors?.length) throw new Error(j.errors.map((e) => e.message).join("; "));
  const rows = j.data.viewer.accounts[0]?.workersInvocationsAdaptive ?? [];
  return rows.reduce((a, x) => ({ requests: a.requests + x.sum.requests, errors: a.errors + x.sum.errors }), { requests: 0, errors: 0 });
}

function upload(o) {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wr-")), "out.ndjson");
  const sha = (env.GITHUB_SHA ?? "local").slice(0, 12);
  const args = ["versions", "upload", "-c", o.config, "--tag", sha, "--message", `${env.GITHUB_REPOSITORY ?? "local"}@${sha} (${env.GITHUB_WORKFLOW ?? "manual"})`];
  log(`$ ${env.WRANGLER ?? "wrangler"} ${args.join(" ")}`);
  const r = spawnSync(env.WRANGLER ?? "wrangler", args, { stdio: "inherit", env: { ...env, WRANGLER_OUTPUT_FILE_PATH: out } });
  if (r.status !== 0) throw new Error(`wrangler versions upload failed (${r.status})`);
  const line = fs.readFileSync(out, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((x) => x.type === "version-upload");
  if (!line?.version_id) throw new Error("no version_id in the wrangler output file");
  return line.version_id;
}

function smoke(o, version) {
  if (!o.smoke) return true;
  const e = { ...env, CF_WORKER: o.worker, CF_VERSION_ID: version, CF_OVERRIDE: `${o.worker}="${version}"` };
  for (let t = 1; t <= 2; t++) {
    log(`smoke (try ${t}): ${o.smoke}`);
    if (spawnSync("bash", ["-c", o.smoke], { stdio: "inherit", env: e }).status === 0) return true;
  }
  return false;
}

async function deployCmd(o) {
  const c = await ctx(o);
  const before = (await c.deployments())[0];
  const old = stableVersion(before);
  if (!old) throw new Error(`${o.worker} has no deployment yet: deploy it once by hand first`);
  const neu = upload(o);
  summary(`### ${o.worker}\n- live before: \`${old}\`\n- new version: \`${neu}\``);
  const back = async (why) => {
    console.log(`::error::${o.worker}: ${why}; putting ${old} back at 100%`);
    await c.deploy([{ version_id: old, percentage: 100 }], `auto-revert: ${why}`);
    summary(`- **reverted** to \`${old}\`: ${why}`);
    process.exit(1);
  };
  if (neu === old) { log("the upload produced the live version; nothing to do"); return; }
  await c.deploy([{ version_id: neu, percentage: 0 }, { version_id: old, percentage: 100 }], `smoke ${neu} at 0%`);
  try { await stagesFor(o, c, neu, old, back); } catch (e) { await back(`rollout error: ${e.message}`); }
}

async function stagesFor(o, c, neu, old, back) {
  if (!smoke(o, neu)) await back("smoke failed at 0%");
  summary("- smoke at 0% (version override): ok");
  const stages = plan(o.stages, (o.stages ?? "100") !== "100" && await hasAffinity());
  if (o.stages && o.stages !== "100" && stages.length === 1) summary("- partial stages skipped: no version-affinity rule on the zone (docs/rollout.md)");
  for (const p of stages) {
    const since = new Date().toISOString();
    await c.deploy(p === 100 ? [{ version_id: neu, percentage: 100 }] : [{ version_id: neu, percentage: p }, { version_id: old, percentage: 100 - p }], `rollout ${p}%`);
    summary(`- ${p}%: ${new Date().toISOString().slice(11, 19)} UTC`);
    if (p === 100) break;
    const end = Date.now() + Number(o.bake ?? 300) * 1000;
    let warned = false;
    while (Date.now() < end) {
      await sleep(Math.min(60000, Math.max(0, end - Date.now())));
      let h = null;
      try { h = await health(o.worker, neu, since); } catch (e) {
        log(`health check unavailable (${e.message}); relying on smoke only`);
        if (!warned) { warned = true; console.log(`::warning::${o.worker}: error-rate gate off (${e.message.slice(0, 120)})`); summary(`- ⚠️ error-rate gate off: ${e.message.slice(0, 200)}`); }
      }
      if (h) { log(`health ${p}%: ${h.requests} requests, ${h.errors} errors`); if (unhealthy(h)) await back(`error rate at ${p}%: ${h.errors}/${h.requests}`); }
    }
    if (!smoke(o, neu)) await back(`smoke failed at ${p}%`);
  }
  summary(`- live: \`${neu}\`\n- rollback: Actions → **rollback** → worker \`${o.worker}\` (puts \`${old}\` back)`);
}

/** After a cancelled or crashed run: a split deployment goes back to its bigger (old) version at 100%. */
async function settleCmd(o) {
  const c = await ctx(o);
  const cur = (await c.deployments())[0];
  if ((cur?.versions ?? []).length < 2) { log(`${o.worker} is not split; nothing to settle`); return; }
  const old = stableVersion(cur);
  await c.deploy([{ version_id: old, percentage: 100 }], "settle: rollout run ended mid-way");
  summary(`- **settled** a split deployment: \`${old}\` back at 100%`);
}

async function rollbackCmd(o) {
  const c = await ctx(o);
  const deps = await c.deployments();
  const to = o.to || rollbackTarget(deps);
  if (!to) throw new Error("no earlier 100% deployment found; pass --to <version-id>");
  await c.deploy([{ version_id: to, percentage: 100 }], `rollback (${env.GITHUB_ACTOR ?? "manual"})`, o.force);
  summary(`### ${o.worker} rolled back\n- from \`${stableVersion(deps[0])}\` to \`${to}\``);
  log(`rolled ${o.worker} back to ${to}`);
}

async function statusCmd(o) {
  for (const d of (await (await ctx(o)).deployments()).slice(0, 5)) log(d.created_on, d.versions.map((v) => `${v.version_id}@${v.percentage}%`).join(" "), d.annotations?.["workers/message"] ?? "");
}

export async function main(argv) {
  const o = parseArgs(argv);
  const run = { deploy: deployCmd, rollback: rollbackCmd, settle: settleCmd, status: statusCmd }[o.cmd];
  if (!run) { console.error("usage: fieldreport rollout deploy|rollback|settle|status --worker <name> ..."); process.exit(2); }
  await run(o).catch((e) => { console.log(`::error::${e.message}`); process.exit(1); });
}
if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
