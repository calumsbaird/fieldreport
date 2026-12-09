# Privacy

> One config decides what is collected, and the banner and the policy page are generated from it. The server enforces it, whatever the browser sends.

## The rule

Privacy is enforced on the server. The client avoids sending what isn't allowed, but the Worker filters every report and visit against the site's config before it is stored, so a modified browser can't put back what the config turned off.

## Presets

| Preset | Collects | Keeps reports / visits | Fits |
|---|---|---|---|
| `minimal` | requests, reports, crashes, screenshots when ticked | 180 / 30 days | essays, docs, a personal site |
| `standard` | + visit telemetry, a random device id, app state | 365 / 90 days | reading apps, tools |
| `max` | + time per subsystem, reading depth, screenshots on crash | 730 / 180 days | games, anything with a renderer |

Any single field can be overridden. The preset is a starting point, not a cage.

## Categories

| Category | What | Needs consent where required |
|---|---|---|
| Page requests | path, status, timing, country, device class. No cookies, no IP | no |
| Reports you send | your text, the page and build, the listed context | no (you sent it) |
| Crash reports | script errors and stalls, with page, build and browser type | no |
| Screenshots | only when you tick the box, or on a crash with `max`. On text pages, a copy of the page instead, without scripts or anything typed into forms | no |
| Session telemetry | frame rate, load times, memory and errors, one record per visit | yes |
| Device id | a random id kept in the browser, not derived from the device | yes |
| App state | a small snapshot the site chooses | no |
| Performance detail | time per part of the app | yes |
| Reading and clicks | how long each section is on screen, summed per page per day | yes |

## Consent by region

Categories that need consent stay off for visitors from the EU, EEA, UK and Switzerland until they accept the banner. A site can ask everyone instead. Region comes from Cloudflare's country hint, which is a hint, not proof, so a site that needs certainty asks everyone.

With `minimal`, nothing needs consent, so there is no banner at all.

## Visitors' control

- Every site serves a generated policy page listing exactly what its config collects.
- A visitor can export or delete everything stored for their browser.
- Old data is deleted on schedule by the cron, per category.
- The owner's own visits are marked and left out of counts and health rules.

The generated policy page is a template, not legal advice.
