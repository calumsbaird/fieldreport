# fieldreport

Bug reports, feedback, crash and performance telemetry, health checks, and rollout monitoring with automatic rollback,
for sites on Cloudflare Workers. No dependencies. One config decides what is collected, the consent banner and the
privacy page, so they always agree. Why and what for: [MISSION.md](MISSION.md).

## Quick start

```js
// fieldreport.config.js
import { defineConfig } from "fieldreport/config";
export default defineConfig({ app: "blog", preset: "standard", privacy: { contact: "privacy@example.com" } });

// src/worker.js
import { withFieldreport } from "fieldreport";
import config from "../fieldreport.config.js";
export default withFieldreport(config, { fetch: (req, env) => env.ASSETS.fetch(req) });
```

```html
<script type="module" src="/fr/client.js" data-fieldreport></script>
```

```jsonc
// wrangler.jsonc
"d1_databases": [{ "binding": "FR_DB", "database_name": "fieldreport", "database_id": "…", "migrations_dir": "node_modules/fieldreport/migrations" }],
"triggers": { "crons": ["*/5 * * * *"] },
"version_metadata": { "binding": "CF_VERSION_METADATA" },      // build id for reports and rollout watch
"assets": { "directory": "public", "run_worker_first": true }    // so the Worker sees (and counts) page requests
```

Then `wrangler d1 migrations apply fieldreport --remote` and `npx fieldreport check https://your.site`.
`npx fieldreport init` writes the config and migration for you. A full example: [examples/basic](examples/basic).

## What you get

| Tier | Turn on with | Gives |
|---|---|---|
| 0 | `withFieldreport` only | Request counts per minute, path, status and country (no IPs, no cookies); `/privacy`; ops stats |
| 1 | the script tag | Feedback button (bug, idea, feedback), optional screenshot, crash capture (errors, rejections, stalls, lost WebGL), visit telemetry, Web Vitals, "Your reports" threads, consent banner |
| 2 | `init({ getState, plugins })`, `fr.span()` | App state on reports, plugin context, time per subsystem |
| Opt-in | `edits.enabled`, `collect.visit`, `collect.reading`, `snapshot.enabled` | Suggested edits (select text, change it, send), the visit behind each report, reading depth per section, a copy of the page on reports from text pages (R2) |
| Server | the cron | Health rules (per visit and field-wide), rollout watch with auto-rollback, retention deletes, triage webhook |
| CLI | `npx fieldreport rollout deploy` | Gradual deploy: upload, smoke at 0%, staged traffic with error-rate gate, automatic revert ([docs/rollout.md](docs/rollout.md)) |

## Config

Start from a preset and override any field (`src/config.js` lists them all):

| Preset | Collects | Retention (reports / visits) |
|---|---|---|
| `minimal` | requests, reports, crashes, screenshots when ticked | 180 / 30 days |
| `standard` | + visit telemetry, a random device id, app state | 365 / 90 days |
| `max` | + perf spans, reading, screenshots on crash | 730 / 180 days |

Categories marked as needing consent (telemetry, device id, perf, reading) stay off for visitors from the EU, EEA, UK and
Switzerland until they accept the banner (`privacy.consentRegions`, or `consentEverywhere: true`). The server enforces
this whatever the client sends. Region comes from `request.cf.country` and is a hint, not proof. The generated policy page
is a template, not legal advice.

**One box.** `ui: { kinds: ["feedback"] }` drops the kind picker: the reader writes anything (a bug, an idea, both) in one
box, and it's stored as a raw report. Splitting a report into work items is triage's job (the owner or an agent), not
the reader's. `ui.prompt` sets the box's placeholder.

**Details, per category.** Each detail that can ride on a report (`screenshot`, `visit`, `state`, `device`, `telemetry`,
`perf`) takes a send mode in `collect`:

| Mode | Sent |
|---|---|
| `true` / `"always"` | with every report, and in the background where the category has a background form (telemetry per visit, the device id) |
| `"report"` | with every report the reader sends; nothing in the background |
| `"on"` / `"off"` | a box in the dialog, ticked or not by default (`"ask"` = `"off"`) |
| `false` | never |

For `screenshot`, `true` is a box (unticked), `"auto"` also attaches one to crash reports, and `"report"` attaches one to
every report. With `ui.offerDetails: true`, a detail that is off for a visitor only because their region needs consent is
offered as an unticked box: ticking it consents for that one report, and nothing is collected in the background. The
server applies the same rule (`reportAllow` in `src/config.js`) whatever the client sends.

Look: `ui: { position, theme: "auto"|"light"|"dark", icon: "beetle"|"bubble"|"<svg…>", label, kinds, prompt, offerDetails, shortcut, accent, button }`.
Everything is styled through CSS variables on `.fr-root` (`--fr-bg`, `--fr-fg`, `--fr-accent`, `--fr-radius`, `--fr-font`, …),
so a site can restyle it with a few lines of CSS. `button: false` hides the launcher; call `fr.open()` from your own UI.

## Client API

```js
import { init } from "/fr/client.js";            // or "fieldreport/client" in a bundler
const fr = init({ build, getState: () => ({ view }), plugins: [{ name: "game", context: () => ({ level }) }] });
fr.open("bug");                                   // the dialog, optionally on a kind
fr.report("text", { kind: "feedback", rating: 4 });
fr.span("physics", () => step());  fr.time("gpu", ms);
fr.ready(); fr.mark("tiles-shown");               // load stages
fr.crash(err);                                    // a caught error as a crash report
```

Plugins: `{ name, context?(), screenshot?(), onCrash?(cause, message), setup?(api) }`. Each plugin's context is capped at 4 KB.

## Worker hooks

`withFieldreport(config, worker, hooks)` or `createFieldreport(config, hooks)`:
`rules: [{ id, label, check(doc) }]` (extra health rules on visit telemetry), `onReport(report, env)`, `db(env)`, `bucket(env)`, `build(env)`, `onError(e)`,
`owner(request, env)` (true for the owner's devices: left out of counts, health and reading), `visit(request, env, { app, kind, path })` (the site's own
analytics for this visit, any small JSON, stored with each report as `analytics`).

## Many sites, one inbox

Bind the same D1 database in every site's Worker; each row carries `app`. An ops-only Worker shows them all:

```js
export default withFieldreport({ app: "ops", preset: "minimal", privacy: { page: false }, ui: { button: false },
  ops: { path: "/", apps: "*", accessTeam: "https://<team>.cloudflareaccess.com", accessAud: "<aud>" },
  owner: { cookie: "fr_owner", domain: ".example.com" } });
```

"This browser" on the ops page sets the owner cookie for every subdomain, signed with `FR_OWNER_SECRET` (set the same secret on each site).

## Routes (under `base`, default `/fr`)

| Route | Who | |
|---|---|---|
| `GET client.js`, `GET config.json`, `GET health` | anyone | client, this visitor's resolved config, liveness |
| `POST report`, `POST tel`, `POST read`, `POST my-data` | same origin | reports (and suggested edits), visit telemetry, reading depth, export or delete this browser's data |
| `GET/POST reports/<id>/thread` | the reporting device (`X-Thread-Key`) | read the thread, reply, reopen |
| `POST agent/report` | `Bearer FR_AGENT_TOKEN` | reports from agents and bots (`source = agent:<name>`), cross-origin allowed |
| `GET admin/reports[?kind&source&since]`, `GET admin/reports/<id>[/shot]`, `POST admin/reports/<id>/events`, `POST admin/erase` | `Bearer FR_ADMIN_TOKEN` or Access | triage: list, read, set stage and reply, erase a device |
| `ops`, `ops/r/<id>`, `ops/stats`, `ops/reading`, `ops/owner` | Cloudflare Access (`ops.accessTeam`, `ops.accessAud`) | server-rendered dashboard |
| `/privacy` | anyone | generated policy page (`privacy.page`, or `false`) |

Secrets (all optional): `FR_ADMIN_TOKEN`, `FR_OWNER_SECRET` (signs the owner cookie), `FR_AGENT_TOKEN`, `FR_NOTIFY_URL` + `FR_NOTIFY_TOKEN` (webhook on new reports,
ids only, debounced), `CF_API_TOKEN` + `CF_ACCOUNT_ID` (auto-rollback; Workers Scripts Edit).

## Develop

`npm test` (Node 22+, SQLite-backed D1), `npm run test:e2e` (Chromium and WebKit, phone and desktop),
`npm run dev` (the example on :8787), `npm run build` after editing `src/client/index.js`.
