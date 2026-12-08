// A D1-shaped wrapper over node:sqlite (real SQLite, the same SQL dialect and JSON functions as D1) for tests and the dev server.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";

export function d1(file = ":memory:") {
  const db = new DatabaseSync(file);
  const stmt = (sql, a) => ({
    bind: (...b) => stmt(sql, b),
    run: async () => { const r = db.prepare(sql).run(...a); return { success: true, meta: { changes: Number(r.changes) } }; },
    all: async () => ({ results: db.prepare(sql).all(...a).map((r) => ({ ...r })) }),
    first: async () => { const r = db.prepare(sql).get(...a); return r ? { ...r } : null; },
  });
  const api = { prepare: (sql) => stmt(sql, []), exec: (sql) => db.exec(sql), raw: db,
    batch: async (list) => { db.exec("BEGIN"); try { const out = []; for (const s of list) out.push(await s.run()); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; } } };
  for (const f of fs.readdirSync(new URL("../migrations/", import.meta.url)).sort()) db.exec(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  return api;
}

/** A tiny in-memory R2 bucket. */
export function r2() {
  const m = new Map();
  return {
    map: m,
    async put(k, v, o) { m.set(k, { body: v, httpMetadata: o?.httpMetadata }); },
    async get(k) { const x = m.get(k); return x ? { body: x.body, httpMetadata: x.httpMetadata } : null; },
    async delete(ks) { for (const k of [].concat(ks)) m.delete(k); },
  };
}
