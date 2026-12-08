# Changelog

## Unreleased
- Mission (draft): goals G8 (suggested edits) and G9 (the visit behind every report: analytics hook, reading depth); O4.3 one inbox across sites; analytics moves from a non-goal to a join.
- Project site in `site/` (not part of the package).

## 0.1.0 (2026-12-08)
First version, extracted and generalised from the feedback kit of the generative-game sites.
- Config with presets (minimal, standard, max), per-category consent by region, generated privacy page and consent banner.
- Worker: report, telemetry, thread, my-data, agent and admin routes; tier 0 request log; ops pages behind Access.
- Client: launcher and dialog (bug, idea, feedback), screenshots, crash capture, Web Vitals, perf spans, threads, plugins.
- Cron: retention, visit and field health rules, rollout watch (auto-rollback opt-in, and only when the Worker's own 5xx share rises too); webhook notify.
- CLI: init, check, rollout (gradual deploy with smoke tests and revert).
