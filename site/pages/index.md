<span class="status">Draft mission · v0.3.0</span>

# Hear from every reader, and close the loop

> One small kit for Cloudflare Worker sites: feedback, suggested edits and comments, crash and health reports, and the visit behind each one, in one inbox for every site, with an answer the reader can see.

<figure class="fig wide"><svg class="arch" viewBox="0 0 640 236" role="img" aria-label="The loop: a reader or the site itself files a report; it lands in one inbox with the visit behind it; the owner or an agent triages it; the fix ships and the reader sees the answer on their own device.">
<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path class="am" d="M0 0L10 5L0 10z"/></marker><marker id="h" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path class="ah" d="M0 0L10 5L0 10z"/></marker></defs>
<rect class="no" x="176" y="6" width="128" height="40" rx="6"/><text class="ns" x="240" y="23" text-anchor="middle">crashes, health,</text><text class="ns" x="240" y="37" text-anchor="middle">bad deploys</text>
<path class="em" d="M240 46V80" marker-end="url(#a)"/>
<rect class="nb" x="8" y="84" width="128" height="56" rx="6"/><text class="nt" x="72" y="108" text-anchor="middle">Reader</text><text class="ns" x="72" y="124" text-anchor="middle">report or edit</text>
<rect class="nm" x="176" y="84" width="128" height="56" rx="6"/><text class="nt" x="240" y="108" text-anchor="middle">One inbox</text><text class="ns" x="240" y="124" text-anchor="middle">with the visit behind it</text>
<rect class="nm" x="344" y="84" width="128" height="56" rx="6"/><text class="nt" x="408" y="108" text-anchor="middle">Triage</text><text class="ns" x="408" y="124" text-anchor="middle">owner or agent</text>
<rect class="nm" x="512" y="84" width="120" height="56" rx="6"/><text class="nt" x="572" y="108" text-anchor="middle">Fix ships</text><text class="ns" x="572" y="124" text-anchor="middle">or rolls back</text>
<path class="em" d="M136 112H172" marker-end="url(#a)"/><path class="em" d="M304 112H340" marker-end="url(#a)"/><path class="em" d="M472 112H508" marker-end="url(#a)"/>
<path class="eh" d="M572 140V196H72V144" marker-end="url(#h)"/>
<text class="el" x="322" y="214" text-anchor="middle">the answer, on the reader's own device</text>
</svg><figcaption>The loop matters more than the widget. Red is the reader; blue is the site, the inbox and the triage behind it.</figcaption></figure>

Most small sites hear nothing from the people who read them. When something breaks on a phone nobody tested, nobody knows. When a reader does write in, the message has no context and they never hear back. fieldreport puts a small button on the page, captures what went wrong automatically, and sends both into one inbox with the visit behind them, where the owner or an agent can act and reply.

It is a library, not a service: each owner deploys it in their own Worker and their own database. One config decides what is collected, and the consent banner and the privacy page are generated from that same config, so they always agree.

<div class="cards"><a class="card" href="mission/"><b>Mission</b><span>The need, the problems, and the goals, with what is built and what is planned.</span></a><a class="card" href="how-it-works/"><b>How it works</b><span>What runs where, and the two lines it takes to add.</span></a><a class="card" href="privacy-model/"><b>Privacy</b><span>What each country requires, and four ways to comply.</span></a><a class="card" href="roadmap/"><b>Roadmap</b><span>What shipped, what's next, and the sites it will run on.</span></a></div>
