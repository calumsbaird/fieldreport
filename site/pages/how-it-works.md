# How it works

> A Worker wrapper, one script tag and one config. Everything else is a line of config.

<figure class="fig wide"><svg class="arch" viewBox="0 0 640 270" role="img" aria-label="What runs where: the reader's browser sends reports, edits, comments, crashes and reading depth to the site's own Worker, which drops anything the config doesn't allow and stores the rest in D1, with screenshots and page copies in R2. The ops page, a webhook and the admin API read them, and replies appear in the reader's thread.">
<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path class="am" d="M0 0L10 5L0 10z"/></marker><marker id="h" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path class="ah" d="M0 0L10 5L0 10z"/></marker></defs>
<rect class="nb" x="8" y="36" width="150" height="76" rx="6"/><text class="nt" x="83" y="60" text-anchor="middle">Reader's browser</text><text class="ns" x="83" y="78" text-anchor="middle">reports, edits, comments</text><text class="ns" x="83" y="94" text-anchor="middle">crashes, reading depth</text>
<rect class="nm" x="200" y="20" width="200" height="108" rx="6"/><text class="nt" x="300" y="50" text-anchor="middle">Your Worker</text><text class="ns" x="300" y="70" text-anchor="middle">withFieldreport(config)</text><text class="ns" x="300" y="88" text-anchor="middle">drops what the config</text><text class="ns" x="300" y="102" text-anchor="middle">doesn't allow</text>
<rect class="nm" x="448" y="20" width="184" height="46" rx="6"/><text class="nt" x="540" y="40" text-anchor="middle">D1</text><text class="ns" x="540" y="56" text-anchor="middle">reports, threads, reading</text>
<rect class="nc" x="448" y="82" width="184" height="46" rx="6"/><text class="nt" x="540" y="102" text-anchor="middle">R2 (optional)</text><text class="ns" x="540" y="118" text-anchor="middle">screenshots, page copies</text>
<path class="em" d="M158 74H196" marker-end="url(#a)"/><path class="em" d="M400 44H444" marker-end="url(#a)"/><path class="em" d="M400 104H444" marker-end="url(#a)"/>
<rect class="nm" x="200" y="172" width="120" height="48" rx="6"/><text class="nt" x="260" y="192" text-anchor="middle">Ops page</text><text class="ns" x="260" y="208" text-anchor="middle">behind Access</text>
<rect class="nm" x="336" y="172" width="120" height="48" rx="6"/><text class="nt" x="396" y="192" text-anchor="middle">Webhook</text><text class="ns" x="396" y="208" text-anchor="middle">wakes triage</text>
<rect class="nm" x="472" y="172" width="160" height="48" rx="6"/><text class="nt" x="552" y="192" text-anchor="middle">Admin API</text><text class="ns" x="552" y="208" text-anchor="middle">owner or agent</text>
<path class="em" d="M260 128V168" marker-end="url(#a)"/><path class="em" d="M390 128V168" marker-end="url(#a)"/><path class="em" d="M552 128V168" marker-end="url(#a)"/>
<path class="eh" d="M260 220V246H83V116" marker-end="url(#h)"/><text class="el" x="172" y="262" text-anchor="middle">replies appear in the reader's thread</text>
</svg><figcaption>Everything runs in the site's own Worker and database. Red is the reader; blue is the owner's side.</figcaption></figure>

<figure class="fig wide"><ol class="layers" aria-label="Turn it on in layers"><li class="core"><b>wrap the Worker</b><span>request counts (no cookies, no IP), a privacy page, ops stats</span></li><li class="core"><b>+ the script tag</b><span>feedback button, screenshots, edits and comments, crashes, consent</span></li><li class=""><b>+ <code>init({ getState, plugins })</code></b><span>app state on reports, time per subsystem</span></li><li class=""><b>+ a cron trigger</b><span>health rules, rollout watch, retention deletes, triage webhook</span></li><li class=""><b>+ <code>fieldreport rollout</code></b><span>a gradual deploy with an error-rate gate and automatic revert</span></li></ol><figcaption>Turn it on in layers. Each one is optional; the first two are the whole setup for most sites.</figcaption></figure>

```js
// src/worker.js
export default withFieldreport(config, { fetch: (req, env) => env.ASSETS.fetch(req) });
```

```html
<script type="module" src="/fr/client.js" data-fieldreport></script>
```
