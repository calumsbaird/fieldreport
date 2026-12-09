# Roadmap

> What shipped in 0.1.0, what comes next, and the sites it will run on first.

## Goals by status

| Goal | Status | Next |
|---|---|---|
| G1. Reports in minutes | Shipped | Install from a tagged release instead of a copy |
| G2. Every report actionable | Shipped | Attach the visit behind each report (G9) |
| G3. Every report closes the loop | Shipped | Show time to first response on the ops page |
| G4. One kit, many sites | Partly | One inbox across sites; every site pinned to a release |
| G5. Privacy fits each site | Shipped | |
| G6. Failures report themselves | Shipped | Rollout watch on the sites that deploy often |
| G7. Real-device performance | Shipped | |
| G8. Readers fix the page | Planned | Suggested edits, below |
| G9. The whole visit | Planned | Analytics hook and reading depth, below |

## Next: one inbox for every site

Today each site has its own ops page. With several sites on one database, the owner should triage all of them in one place: an option for the ops page to list every site's reports, with a filter per site, behind the owner's existing sign-in. One check decides which devices are the owner's, so the owner's own visits are left out of every count on every site.

## Next: the visit behind every report (G9)

- **Analytics hook.** A site that already counts its own visits passes a hook that links a report to that visit: entry page, referrer, pages seen. A site with none gets the same from fieldreport's own request log.
- **Reading depth.** With consent, the page notes how long each section is on screen and how far down the reader got, and sends it once when the page is hidden. The server sums it per page, section and day, so it answers "does anyone reach section three?" without keeping a record per person.
- **On the report.** The ops page shows the visit beside the report: where they came from, what they read, and where they were when they wrote.

## Next: suggested edits (G8)

- **Select, edit, send.** A reader selects text on the page and taps "Suggest edit". The sentence opens in place as an editable box; they change it and send.
- **It's a report.** The edit is a report of kind `edit` with the page, the build, the nearest heading, and the text before and after. Same thread, same privacy, same inbox.
- **Easy to apply.** Because it carries the exact before and after, the owner or an agent can find it in the source and open a pull request without retyping. The reader sees "shipped" on their thread.
- **Never live.** Nothing changes on the page until the owner accepts it. Off by default; a site turns it on in its config.

## Sites

| Site | Preset | Why |
|---|---|---|
| This site | `minimal` + suggested edits | It should use what it describes |
| csbaird.com | `minimal` | Essays: feedback and crashes, no banner. Its own visit counts join through the analytics hook |
| Hanzi Reader | `standard` + reading depth | A reading app used on phones: crashes, device and reading depth matter most |
| Factory | `minimal` + suggested edits | A reference site that should improve from its readers |

## Later

- Ship each fix as its own Worker version to a slice of readers, and let fieldreport's signals promote or roll it back before it merges.
- Session replay and heatmaps, as sampled, opt-in plugins.
