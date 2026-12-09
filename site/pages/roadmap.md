# Roadmap

> What shipped, what comes next, and the sites it runs on. Status per goal is on the [Mission](../mission/) page.

## Shipped in 0.2 and 0.3

- **One inbox for every site**, with a filter per site and the owner's own visits left out everywhere.
- **The visit behind every report** (G9): entry page, pages seen, reading depth per section, and a hook that joins a site's own analytics.
- **Readers mark up the page** (G8): select text, then suggest an edit or comment on it. Each is a report with a thread.
- **A copy of the page** on text sites, in place of a screenshot.

## Next

| What | Goal |
|---|---|
| Accepted edits become a pull request with no retyping | G8 |
| Every site pinned to a release, fixes reaching all within a day | G4 |
| Honour Global Privacy Control as "no" to optional categories | G5 |
| Regressions caught per build from field timings | G7 |

## Later

- **Replay what the reader saw** (G10): a sampled, opt-in recording of the visit, in the bucket.
- **Fixes prove themselves before they merge** (G11): each fix ships to a slice of readers, and fieldreport's signals promote or roll it back.

## Sites

| Site | Preset | Why |
|---|---|---|
| This site | `minimal` + edits, comments and reading depth | It should use what it describes |
| csbaird.com | `minimal` | Essays: feedback and crashes, no banner. Its own visit counts join through the analytics hook |
| Hanzi Reader | `standard` + reading depth | A reading app used on phones: crashes, device and reading depth matter most |
| Factory | `minimal` + suggested edits | A reference site that should improve from its readers |
