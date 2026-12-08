# How it works

> A Worker wrapper, one script tag and one config. Everything else is turned on by adding a line.

## The loop

1. **Something is reported.** A reader taps the button and picks bug, idea or feedback, optionally with a screenshot. Or the page reports itself: a script error, a stall, a lost graphics context. Or the server does: a health rule fails, or a deploy raises the error rate.
2. **It lands with context.** Build, page, device class, recent errors and any app state the site chooses are attached automatically, so nobody has to ask "which browser?".
3. **Triage wakes up.** A webhook fires on each new report (ids only, debounced). The owner, or an agent, reads it through the admin API or the ops page and sets a stage: received, backlog, working, PR, shipped.
4. **The reader sees it.** Each report gets a thread, readable only from the device that sent it. Stage changes and replies show up there, and the reader can answer or reopen.
5. **The wait is measured.** Time to first response and time to shipped are recorded for every report.

## Tiers

| Tier | Turn on with | Gives |
|---|---|---|
| 0 | wrap the Worker | Request counts per minute, path, status and country (no IPs, no cookies), a privacy page, ops stats |
| 1 | the script tag | Feedback button, screenshots, crash capture, visit telemetry, Web Vitals, reader threads, consent banner |
| 2 | `init({ getState, plugins })` | App state on reports, plugin context, time per subsystem |
| Server | a cron trigger | Health rules, rollout watch with optional auto-rollback, retention deletes, triage webhook |
| CLI | `npx fieldreport rollout deploy` | Gradual deploy: smoke test at 0%, staged traffic with an error-rate gate, automatic revert |

## Adding it to a site

```js
// fieldreport.config.js
export default defineConfig({ app: "blog", preset: "minimal", privacy: { contact: "privacy@example.com" } });

// src/worker.js
export default withFieldreport(config, { fetch: (req, env) => env.ASSETS.fetch(req) });
```

```html
<script type="module" src="/fr/client.js" data-fieldreport></script>
```

Bind a D1 database, apply the migration, and `npx fieldreport check https://your.site` confirms it answers. One database can serve every site: each row carries the site's name.

## What a report carries

| Part | Example | Needs |
|---|---|---|
| What the reader wrote | "The second chart is blank" | nothing: they sent it |
| Where | page, scroll position, viewport | nothing |
| Which build | the Worker version id | nothing |
| Device class | iPhone, Android phone, Desktop | nothing |
| Recent errors | the last script errors on this page | crash capture |
| Screenshot | the page as they saw it: an image of a canvas, or a copy of the page on text sites | the reader ticks the box |
| App state | the current view, a level, a setting | the site opts in |
| The visit | entry page, referrer, pages seen, reading depth | planned (G9) |

## For agents

Agents read reports first. Context is structured JSON, report text is always treated as untrusted data, and agents can file reports of their own with a token (`source = agent:<name>`). One report per cause: repeats of the same crash add to a count instead of a new report.

## Restyling

The button and dialog are styled through CSS variables (`--fr-bg`, `--fr-fg`, `--fr-accent`, `--fr-radius`, `--fr-font`), so a site can make them match in a few lines. Or hide the launcher and call `fr.open()` from the site's own link.
