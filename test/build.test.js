import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";

test("client-source.js matches src/client/index.js (run npm run build)", () => {
  const r = spawnSync(process.execPath, ["bin/build-client.mjs", "--check"], { cwd: new URL("..", import.meta.url) });
  assert.equal(r.status, 0, String(r.stderr));
});

test("no runtime dependencies and nothing project-specific in src", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url)));
  assert.equal(pkg.dependencies, undefined);
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
  for (const f of walk(new URL("../src", import.meta.url).pathname)) {
    assert.doesNotMatch(fs.readFileSync(f, "utf8"), /csbaird|generative|gg-telemetry|zombie/i, f);
  }
});
