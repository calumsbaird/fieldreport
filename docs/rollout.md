# Rollout and rollback

Two parts, both off until configured.

| Part | Runs | Does |
|---|---|---|
| `fieldreport rollout deploy` | CI or a terminal | Uploads a new Worker version, smoke-tests it at 0% (version override), walks `--stages` with an error-rate gate during `--bake`, then 100%. Any failure puts the old version back and exits 1 |
| Rollout watch | the Worker's cron (`config.watch.worker`) | After a deploy, compares the new build's error visits with the builds before it; when clearly worse, files one health report and rolls the Worker back to its previous 100% version |

## CLI

```sh
CLOUDFLARE_API_TOKEN=… npx fieldreport rollout deploy --worker my-site --config wrangler.jsonc \
  --smoke "node smoke.mjs" --stages 10,100 --bake 300
npx fieldreport rollout rollback --worker my-site [--to <version-id>]
npx fieldreport rollout settle   --worker my-site    # after a cancelled run: a split goes back to the old version
npx fieldreport rollout status   --worker my-site
```

The smoke command gets `CF_OVERRIDE` (the `Cloudflare-Workers-Version-Overrides` header value that routes a request to
the new version), `CF_WORKER` and `CF_VERSION_ID`.

Partial stages need version affinity, so a page and its hashed assets come from one version: a zone Transform Rule
that sets the `Cloudflare-Workers-Version-Key` request header. Set `CF_AFFINITY_ZONE` to the zone id (and
`CF_AFFINITY_ASSUMED=1` if the token can't read rules). Without it the rollout goes 0% (smoke) → 100%.

## Watch thresholds (`config.watch`)

| Field | Default | |
|---|---|---|
| `windowMin` | 120 | a build is "new" for this long after its first visit |
| `baselineHours` | 24 | older builds' visits in this window are the baseline |
| `minSessions`, `minErrors` | 10, 3 | evidence needed before judging |
| `ratio`, `margin` | 2, 0.1 | worse than 2× the baseline share and more than baseline + 10 points |
| `rollback` | false | true = put the previous version back (needs `CF_API_TOKEN`, `CF_ACCOUNT_ID`) |
| `serverErrors` | true | also require the Worker's own 5xx share to rise: visit telemetry comes from browsers and can be forged |

It only rolls back the version whose first traffic came 10 minutes before to 30 minutes after the build's first visit,
so a stale tab or another Worker's deploy never triggers it.
