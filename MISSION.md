# Mission

> Readers tell a site what's wrong. The owner sees what they saw, fixes it and answers.

**Status: draft.** Goals marked *planned* are not built yet. The design is in the [README](README.md).

## Need

**Small sites need to hear from their readers, see what they saw, and fix it fast.**

## Problems

### Reports arrive without context
<!-- diagram: context -->
"It broke", with no page, build, device or screenshot. The fix starts with a guess.

### Reports and analytics live apart
<!-- diagram: apart -->
A report says what went wrong. Analytics says what people did. Neither alone shows the visit behind the report.

### Nobody knows what gets read
<!-- diagram: depth -->
A page view says a page was opened, not whether anyone reached the third section.

### Text feedback is a paraphrase
<!-- diagram: paraphrase -->
A reader who spots a muddled sentence has to describe it, and the owner has to find it again.

### Crashes on untested devices go unseen
<!-- diagram: crash -->
Old phones, WebKit, lost graphics: only automatic capture finds them.

### Reports fall into a void
<!-- diagram: void -->
The reader never hears back, and nobody measures the wait.

### Bad deploys are found by readers
<!-- diagram: deploy -->
A release that raises errors should be caught and rolled back before people notice.

### Every site rebuilds it
<!-- diagram: drift -->
Each copy drifts, and a fix in one site never reaches the others.

## Assumptions and constraints

### Cloudflare Workers only
*Constraint.* Sites run on Workers with D1, and optionally R2 and Access. No other servers.

### Zero runtime dependencies
*Constraint.* One client file and one Worker wrapper, nothing to keep patched.

### Privacy is set per site and enforced on the server
*Constraint.* What a site may collect lives in config. The server drops what isn't allowed, whatever the client sends.

### Upgrades never change behaviour
*Constraint.* New features land behind config, off by default.

### The loop matters more than the widget
*Assumption.* Report, triage, reply and a measured wait are worth more than a nicer button.

### Agents read reports first
*Assumption.* Context is structured data, and report text is always untrusted.

### One owner runs many small sites
*Assumption.* One database and one inbox serve them all.

### Sites may already count visits
*Assumption.* fieldreport joins a site's own analytics rather than replacing them.

## Goals and objectives

Each goal has one measure of whether it's met, and objectives that make it likely.

### G1. Any Worker site gets reports in minutes
Status: shipped
Measure: time from deciding to add it to the first real report.
- Two-line setup
- Light: small client, no runtime dependencies

### G2. Every report is actionable
Status: shipped
Measure: share of reports triaged without asking the reader a question.
- Build, page, device and recent errors attached automatically
- One box for anything: the reader never sorts their report into a type
- Each detail sent always, with every report, by a box ticked or not, or never, as the site and the law allow

### G3. Every report closes the loop
Status: shipped
Measure: share of reports with an answer the reader can see.
- Triage woken on each report
- Readers see progress and replies in a thread on their device

### G4. One kit, many sites, no drift
Status: shipped
Measure: share of sites on a current version.
- Extended by config and hooks, never forks
- One inbox for every site
- Fixes reach every site within a day *(planned)*

### G5. Privacy fits each site and the law
Status: shipped
Measure: collection, consent banner and policy page always agree.
- Presets with per-site overrides
- Readers can export and delete their data; retention runs on a schedule

### G6. Failures report themselves
Status: shipped
Measure: share of problems found by an automated report before a person notices.
- Crashes, error spikes, health checks and bad deploys file reports
- One report per cause, counted

### G7. Know how it runs on real devices
Status: shipped
Measure: slowest device class and costliest part named from field data under a day old.
- Time per subsystem
- Regressions caught per build *(planned)*

### G8. Readers can mark up the page itself
Status: shipped
Measure: share of text problems that arrive as a ready edit or a pinned comment, not a description.
- Select text, then suggest an edit or comment on it
- An edit or comment is a report, with the same thread and privacy
- Accepted edits become a commit with no retyping *(planned)*

### G9. See the whole visit behind every report
Status: shipped
Measure: share of reports where the visit behind it is one click away.
- Entry page, referrer and pages seen, with consent
- Reading depth per section, summed per day
- Joins the site's own analytics through a hook
- The owner's own visits left out everywhere

### G10. Replay what the reader saw
Status: planned
Measure: share of hard-to-reproduce bugs fixed from the replay alone.
- A sampled, opt-in recording of the visit, stored in the bucket
- Same consent and retention as screenshots

### G11. Fixes prove themselves before they merge
Status: planned
Measure: share of fixes promoted or rolled back by field signals, not by hand.
- Each fix ships as its own version to a slice of readers
- fieldreport's signals promote it or roll it back

## Non-goals

- An issue tracker: fieldreport hands off to triage through a webhook and the admin API.
- Accounts for readers, or a hosted service. Each owner deploys it.
- Replacing a site's analytics: it joins them and adds what they lack.
- A live editor or CMS: an edit is a proposal the owner accepts, never a change to the live page.
