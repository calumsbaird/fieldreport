# Mission

> Hear from every reader, see the visit behind every report, and close the loop on every site.

Need, problems, assumptions, then goals with measures (MOE: is the goal met? MOPs: is the kit doing what makes it likely?).
The design that meets them is in the [README](README.md) and the code.

**Status: draft.** G8 and G9 are new and not built yet; the rest shipped in 0.1.0.

## Need

**One small kit that lets any Cloudflare Worker site hear from its readers, see what they did and what went wrong, and feeds that straight into the owner's triage.**

## Problems

| Problem | Why it matters |
|---|---|
| Reports arrive without context | "It broke" with no build, device, state or screenshot: the fix starts with a guess |
| Reports and analytics live apart | A report says what went wrong; analytics says what people did. Neither alone shows the visit behind the report |
| Nobody knows what gets read | Page views say a page was opened, not whether anyone reached the third section |
| Text feedback is a paraphrase | A reader who spots a typo or a muddled sentence has to describe it, and the owner has to find it again |
| Crashes on devices nobody tests go unseen | Old phones, WebKit, lost WebGL contexts: only automatic capture finds them |
| Every project rebuilds it, and copies drift | A fix in one site never reaches the others |
| Reports fall into a void | The reporter never hears back, and the wait isn't measured |
| Privacy needs differ per project | A game wants all the telemetry it can get; a docs site almost none; some regions require consent |
| Bad deploys are found by users | A release that raises errors should roll itself back |

## Assumptions

- **A1.** Sites run on Cloudflare Workers (D1, optionally R2 and Access). No other servers.
- **A2.** The loop matters more than the widget: report → triage → reply on the reporter's device → measured wait.
- **A3.** Agents read reports first, so context is machine-readable and report text is always untrusted data.
- **A4.** Law, platforms and sites change, so behaviour lives in config and hooks, not forks.
- **A5.** Some sites already count their own visits. fieldreport joins that data rather than replacing it, and fills the gaps itself where a site has none.
- **A6.** One owner runs many small sites, so one database and one inbox serve all of them.

## Goals and objectives

| Goal | MOE | Objectives (MOPs) |
|---|---|---|
| **G1. Any Worker site gets reports in minutes** | Time from deciding to add it to the first real report | O1.1 Two-line setup (lines in the smallest example). O1.2 Light (client gzip size; runtime dependencies: 0) |
| **G2. Every report is actionable** | Share triaged without asking the reporter a question | O2.1 Context collected automatically (share with build, device, errors). O2.2 Quick to send (taps: 2) |
| **G3. Every report closes the loop** | Share with an answer the reporter can see | O3.1 Triage woken on each report (time to first event). O3.2 Reporters see progress (share with a thread) |
| **G4. One kit, many sites, no drift** | Sites on a current version | O4.1 Extend by config and hooks (forks: 0). O4.2 Fixes reach every site (days from fix to all sites). O4.3 One inbox for every site (sites whose reports are triaged in one place) |
| **G5. Privacy fits each site and the law** | Collection, banner and policy page always agree | O5.1 Presets plus overrides (code changes needed for privacy: 0). O5.2 Visitors control their data (export and delete served; retention on schedule) |
| **G6. Failures report themselves** | Share of problems found by an automated report before a person notices | O6.1 Crashes, error spikes, field health and bad deploys all file reports. O6.2 One report per cause (deduplicated, counted) |
| **G7. Know how it runs on real devices** | Slowest device class and costliest part named from field data under a day old | O7.1 Time per subsystem (spans). O7.2 Regressions caught per build |
| **G8. Readers can fix the page itself** | Share of text problems that arrive as a ready edit, not a description | O8.1 Quick to suggest (select, edit, send: taps 3). O8.2 Edits apply cleanly (share of accepted edits that become a commit with no retyping). O8.3 Same loop and privacy as any report (an edit is a report with a thread) |
| **G9. See the whole visit behind every report** | Share of reports where the visit behind it (entry page, referrer, pages seen, how far they read) is one click away | O9.1 Joins a site's own analytics through a hook (sites joined). O9.2 Reading depth per section per page, summed per day, with consent (pages measured). O9.3 The owner's own visits left out everywhere by one shared check |

## Non-goals (for now)

- An issue tracker: fieldreport hands off to triage through a webhook and the admin API.
- Accounts for reporters, or multi-tenant SaaS. It is a library each owner deploys.
- Replacing a site's own analytics: it links to them through a hook and adds what they lack (reading depth, errors per visit). Where a site has none, tier 0 counts what the Worker answers.
- A live editor or CMS: a suggested edit is a proposal the owner accepts, never a change to the live page.
- Session replay and heatmaps: later, as sampled, opt-in plugins.

## Future

Ship each fix as its own Worker version to a slice of users, let fieldreport's signals promote or roll it back, and
merge to the main branch after the version has proved itself. Revisit when merge-to-live is the slowest stage.
