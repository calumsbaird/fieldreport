-- fieldreport schema v1. Apply with: wrangler d1 migrations apply <db> --remote (migrations_dir points here, see README).
-- Every row carries `app`, so one database can serve many sites (one database per jurisdiction).

-- One row per visit (session telemetry). doc = the client's JSON, filtered by the privacy policy on the server.
CREATE TABLE IF NOT EXISTS fr_sessions (
  id          TEXT PRIMARY KEY,
  app         TEXT NOT NULL,
  build       TEXT NOT NULL DEFAULT '',
  device_id   TEXT NOT NULL DEFAULT '',
  country     TEXT NOT NULL DEFAULT '',
  device      TEXT NOT NULL DEFAULT '',          -- device class: iPhone, Android phone, Desktop, ...
  errors      INTEGER NOT NULL DEFAULT 0,
  crashes     INTEGER NOT NULL DEFAULT 0,
  test        INTEGER NOT NULL DEFAULT 0,        -- automated browser or crawler
  owner       INTEGER NOT NULL DEFAULT 0,        -- the owner's own device (config.owner.cookie)
  doc         TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS fr_sessions_app ON fr_sessions (app, updated_at);
CREATE INDEX IF NOT EXISTS fr_sessions_device ON fr_sessions (device_id);

-- Every report: people (bug, feature, feedback, survey), the client (crash), the server (health), agents (agent).
CREATE TABLE IF NOT EXISTS fr_reports (
  id          TEXT PRIMARY KEY,
  app         TEXT NOT NULL,
  kind        TEXT NOT NULL,
  source      TEXT NOT NULL DEFAULT 'web',       -- web | server | agent:<name>
  build       TEXT NOT NULL DEFAULT '',
  path        TEXT NOT NULL DEFAULT '',
  session_id  TEXT,
  device_id   TEXT NOT NULL DEFAULT '',
  country     TEXT NOT NULL DEFAULT '',
  device      TEXT NOT NULL DEFAULT '',
  text        TEXT NOT NULL DEFAULT '',
  fingerprint TEXT NOT NULL DEFAULT '',          -- same cause = same fingerprint; repeats add to count
  count       INTEGER NOT NULL DEFAULT 1,
  test        INTEGER NOT NULL DEFAULT 0,
  owner       INTEGER NOT NULL DEFAULT 0,
  thread_hash TEXT NOT NULL DEFAULT '',          -- SHA-256 of the reporting device's thread key
  shot        TEXT,                              -- screenshot data URL (when no R2 bucket is bound)
  shot_key    TEXT,                              -- R2 object key (when FR_BUCKET is bound)
  doc         TEXT NOT NULL,                     -- the rest of the report (context, state, errors, perf)
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS fr_reports_app ON fr_reports (app, created_at);
CREATE INDEX IF NOT EXISTS fr_reports_fp ON fr_reports (app, fingerprint);
CREATE INDEX IF NOT EXISTS fr_reports_device ON fr_reports (device_id);

-- A report's thread: stage changes and messages. by = agent | reporter | owner | auto.
CREATE TABLE IF NOT EXISTS fr_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id   TEXT NOT NULL,
  stage       TEXT NOT NULL DEFAULT '',          -- '' (message) | received | backlog | working | pr | shipped | reopened | closed
  text        TEXT NOT NULL DEFAULT '',
  ref         TEXT NOT NULL DEFAULT '',
  by          TEXT NOT NULL DEFAULT 'agent',
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS fr_events_report ON fr_events (report_id, id);

-- Tier 0: request counts per minute, path, status class and country. No IPs, no user agents.
CREATE TABLE IF NOT EXISTS fr_requests (
  app         TEXT NOT NULL,
  minute      TEXT NOT NULL,                     -- 2026-12-08T02:31
  path        TEXT NOT NULL,
  status      INTEGER NOT NULL,                  -- 2, 3, 4, 5 (class)
  country     TEXT NOT NULL DEFAULT '',
  bot         INTEGER NOT NULL DEFAULT 0,
  n           INTEGER NOT NULL DEFAULT 0,
  ms_sum      INTEGER NOT NULL DEFAULT 0,
  ms_max      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app, minute, path, status, country, bot)
);

-- Small state: notify debounce, health cooldowns.
CREATE TABLE IF NOT EXISTS fr_kv (
  k           TEXT PRIMARY KEY,
  v           TEXT NOT NULL DEFAULT '',
  at          TEXT NOT NULL
);
