# Privacy

> The rules differ by country. One config picks how strict a site is, and the banner, the policy page and the server all follow it.

Status as of December 2026. This is a map of the rules, not legal advice.

## The problem

A site that measures anything beyond the request itself (a device id, reading depth, a visit record) stores or reads something on the reader's device. Whether that needs the reader's permission first depends on where they are.

| Where the reader is | The rule for anything not strictly needed | What it means for a site |
|---|---|---|
| **EU and EEA** | Opt-in first (ePrivacy 5(3) and GDPR). A proposed exemption for aggregated first-party analytics (the Digital Omnibus) is still being negotiated and isn't law | Ask before turning on analytics, and make "no" as easy as "yes" |
| **UK** | Opt-in first, except since 2026 for first-party statistics used only to improve the site, if readers are told and can object | Simple first-party counts may run without a banner; anything more still asks |
| **Switzerland** | Tell readers and let them object; opt-in only for sensitive data or profiling | A clear policy page; a banner is the cautious choice |
| **US states** | Opt-out. About a dozen states require honouring Global Privacy Control signals for sale, sharing and targeted ads | Don't sell or share. First-party data kept to the site falls outside most of it; publish a policy |
| **Canada** | Federal law accepts implied consent for low-risk data. Quebec's Law 25 needs anything that can identify, locate or profile a reader off by default | Outside Quebec, notice is usually enough; for Quebec, ask first |
| **Elsewhere** | Mostly a legal basis and a notice (Brazil's LGPD is GDPR-like) | A policy page, deletion on request, limited retention |

Everywhere: say what is collected, keep it only as long as needed, and let people see and delete it.

## The options

Four ways to stay compliant. Each is a line of config.

| Option | What readers see | fieldreport config | Fits |
|---|---|---|---|
| **1. Notice only** | A policy page, no banner anywhere | `preset: "minimal"`: requests, reports, crashes and ticked screenshots. Nothing that needs consent | Essays, docs, a personal site |
| **2. Ask where the law requires** | A banner in the EU, EEA, UK and Switzerland; elsewhere the extras are on, listed in the policy | `preset: "standard"` or `"max"` (the default regions) | Most sites with readers worldwide |
| **3. Ask everyone** | The same banner for every reader | `privacy: { consentEverywhere: true }` | Sites that want one behaviour, or can't trust the country hint |
| **4. Ask fewer** | No banner for UK readers when the extras are first-party statistics only | Drop `GB` from `privacy.consentRegions` | Sites whose extras are only reading depth and visit counts |

Two refinements apply to any option:

- **Add Quebec or Canada.** Add `CA` to `privacy.consentRegions` to ask Canadian readers first. Country is the finest level the region check uses today.
- **Honour Global Privacy Control.** fieldreport never sells or shares data. Treating the signal as "no" to every optional category is *planned*.
- **Let readers add details anyway.** With `ui.offerDetails`, a detail the region turns off is still offered as an unticked box. Ticking it is consent for that one report.

## How each detail is sent

The reader writes in one box. What goes with it is set per detail: the screenshot, the pages in this visit, app state, the device id, performance numbers and time per part of the app.

| Mode | What happens | For example |
|---|---|---|
| `"always"` | Sent with every report, and collected in the background without one | A game that needs performance numbers from every session |
| `"report"` | Sent with every report, never without one | The pages a reader opened before writing in |
| `"on"` | A box in the dialog, ticked by default | A screenshot of a game scene |
| `"off"` | A box, unticked by default | App state on a site where it may be personal |
| `false` | Never | Anything the site has no use for |

The presets set these for you, and the consent rule on top decides what each reader is asked.

## What each preset collects

| Preset | Collects | Keeps reports / visits |
|---|---|---|
| `minimal` | requests, reports, crashes, screenshots when ticked | 180 / 30 days |
| `standard` | + session telemetry, a random device id, app state | 365 / 90 days |
| `max` | + time per subsystem, reading depth, screenshots on crash | 730 / 180 days |

Any single category can be turned on or off on top of a preset.

| Category | Asks first in consent regions |
|---|---|
| Page requests (path, status, country, device class; no cookies, no IP) | no |
| Reports, edits and comments the reader sends | no: they chose to send it |
| Crash reports | no |
| Screenshots, or a copy of the page on text sites, when ticked | no: they ticked it |
| Pages in this visit, sent with a report | no: sent only with their report |
| App state | no |
| Session telemetry, device id, performance detail, reading depth | yes |

## How it holds

- **The server enforces it.** The Worker filters every report and visit against the config before storing it, so a modified browser can't put back what the config turned off.
- **The policy page is generated** from the same config, so it always lists exactly what is collected.
- **Readers can export or delete** everything stored for their browser.
- **Old data is deleted on schedule**, per category.
- **The country is a hint**, from Cloudflare. Unknown countries are treated as needing consent; a site that needs certainty asks everyone.

## Sources

- EU: [the Digital Omnibus and cookies, October 2026](https://cookiecrumbs.eu/blog/digital-omnibus-cookies.html), [the proposal is not law yet](https://lawcel.com/blog/digital-omnibus-cookie-banner-rules-still-apply)
- UK: [ICO final guidance on the new exceptions](https://marketinglaw.osborneclarke.com/advertising-regulation/new-exceptions-explained-in-ico-final-guidance-on-storage-and-access-technologies-could-online-advertising-be-next/)
- US: [Global Privacy Control requirements by state](https://cookie-script.com/privacy-laws/universal-opt-out-mechanisms-in-us-privacy-laws-gpc-requirements-by-state)
- Canada: [Quebec's Law 25 and cookies](https://mccarthy.ca/en/insights/blogs/techlex/quebecs-law-25-and-cookies-not-so-cookie-cutter)
