# Changelog

## 0.5.0 (2026-12-12)
Nothing changes for an existing site until it sets one of these. Apply migration `0004_guard.sql` before turning the guard on.
- **Load timing** (`timing.enabled`, telemetry category): the load's phases (redirect, DNS, connect, TLS, server wait, download, first paint, DOM, load), the page's `Server-Timing` entries and the slowest `timing.resources` files by path (no query strings). Shown as a table on each report's ops page.
- **Abuse guard** (`guard.enabled`) for sites anyone can reach: per-visitor hourly limits per route (a salted, daily hash of the IP address, never stored past its hour), per-app daily caps on reports, crash reports and stored image MB (over it, reports keep their text), a hidden field and a minimum fill time that drop bot reports quietly, and optional Cloudflare Turnstile on reports people send (`guard.turnstile.siteKey` plus the `FR_TURNSTILE_SECRET` secret). The owner skips it when proven (`hooks.owner` or a cookie signed with `FR_OWNER_SECRET`); the cron expires the counters.
- The dialog shows the server's reason when a send is refused (a limit, a failed check).

## 0.4.0 (2026-12-09)
Nothing changes for an existing site until it sets one of these.
- **One box**: with `ui.kinds: ["feedback"]` the dialog is one text box for anything (prompt "What's on your mind? A problem, an idea, anything.", or `ui.prompt`). Reports are stored raw; triage splits them into work items.
- **A send mode per detail** (`collect.screenshot|visit|state|device|telemetry|perf`): `true`/`"always"` (background and every report), `"report"` (every report, no background), `"on"`/`"off"` (a box, ticked or not), `false`. The server enforces it per report (`reportAllow`), so `/tel` refuses report-only telemetry and crashes carry only background details. Reports list the ticked boxes in `doc.details`.
- **`ui.offerDetails`**: details off only because of the visitor's region are offered as unticked boxes; a tick is consent for that report.

## 0.3.0 (2026-12-09)
- **Comments on text** (with `edits.enabled`, no new switch): the selection pill offers "Suggest edit" and "Comment". A comment is a report of kind `comment` carrying the selected text, paragraph and heading; ops shows it as "Comment on". No migration.
- Mission rewritten: a one-line need, problems, assumptions and constraints, goals with objectives and a status (planned goals G10 replay and G11 fixes that prove themselves).

## 0.2.0 (2026-12-08)
Everything new is off by default: upgrading changes nothing until a site turns it on. Apply migrations `0002_reading.sql` and `0003_snapshots.sql`.
- **Page snapshots** (`snapshot.enabled`, needs an R2 bucket; migration `0003_snapshots.sql`): on pages without a canvas the screenshot box attaches a copy of the page (scripts, form entries, iframes and `[data-fr-private]` removed). Ops shows it in a sandboxed frame at the reader's width and scroll; retention and erase delete it.
- **Suggested edits** (`edits.enabled`): readers select text, tap "Suggest edit", change it and send. A report of kind `edit` with the text before and after, the paragraph and the nearest heading; same thread and inbox. Ops shows a word diff.
- **The visit** (`collect.visit`): the pages opened in this tab, how far down each, the entry page and referrer host, sent only with a report.
- **Reading depth** (the `reading` category, consent where required): seconds per section and the furthest point, summed per page, section and day in `fr_reading`. No per-visitor rows. Ops page `/reading`.
- **Analytics hook** `hooks.visit(request, env, info)`: the site's own analytics for this visit, stored with each report.
- **Owner check**: `hooks.owner(request, env)`, or a signed owner cookie (`FR_OWNER_SECRET`) that the ops page sets from "This browser", optionally on a parent domain (`owner.domain`).
- **One inbox for many sites**: `ops.apps` = `"self"` (default), `"*"` or a list; app filter on every ops page and an every-site overview on Stats. `ops.path: "/"` serves ops at the root of an ops-only Worker.
- Mission (draft): goals G8 (suggested edits) and G9 (the visit behind every report: analytics hook, reading depth); O4.3 one inbox across sites; analytics moves from a non-goal to a join.
- Project site in `site/` (not part of the package).

## 0.1.0 (2026-12-08)
First version, extracted and generalised from the feedback kit of the generative-game sites.
- Config with presets (minimal, standard, max), per-category consent by region, generated privacy page and consent banner.
- Worker: report, telemetry, thread, my-data, agent and admin routes; tier 0 request log; ops pages behind Access.
- Client: launcher and dialog (bug, idea, feedback), screenshots, crash capture, Web Vitals, perf spans, threads, plugins.
- Cron: retention, visit and field health rules, rollout watch (auto-rollback opt-in, and only when the Worker's own 5xx share rises too); webhook notify.
- CLI: init, check, rollout (gradual deploy with smoke tests and revert).
