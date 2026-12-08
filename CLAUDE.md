# fieldreport
Feedback, crash and perf telemetry, health checks and rollout watch for Cloudflare Worker sites. Goals: [MISSION.md](MISSION.md); usage: [README.md](README.md).

## Layout
| Path | |
|---|---|
| `src/config.js` | presets, categories, consent rules (plain data, shared by Worker and client) |
| `src/worker/` | `index.js` (entry, cron), `api.js` (routes), `health.js`, `watch.js`, `requests.js`, `policy.js`, `ops.js`, `notify.js` |
| `src/client/index.js` | browser client, one module, no imports; `npm run build` regenerates `src/worker/client-source.js` |
| `bin/` | CLI (`init`, `check`, `rollout`) |
| `migrations/` | D1 schema (`fr_*` tables) |
| `site/` | the project site (fieldreport.csbaird.com): `pages/*.md`, Mission is `../MISSION.md`; `cd site && npm ci && npm run build` |
| `test/` | `*.test.js` (node:test, SQLite D1), `e2e.mjs` (Playwright Chromium + WebKit), `devserver.mjs` |

## Rules
- Zero runtime dependencies. Generic only: no project-specific names, hosts or ids (this may go public). `site/` is the one exception: it names its own host and the sites it runs on.
- Mission pages are continuous documents: no section snapping.
- Privacy is enforced on the server (`filterDoc`, `allowed`); the client only avoids sending what isn't allowed.
- New behaviour lands behind config, off by default, so upgrades never change a site's behaviour. Bump `version` and `CHANGELOG.md`.
- Before pushing: `npm run build`, `npm test`, `npm run test:e2e` (both engines). Screenshots never in git.
- Commit with `git -c user.name=Claude -c user.email=noreply@anthropic.com commit`; work on `claude/<task>` branches, PR to `main`.
