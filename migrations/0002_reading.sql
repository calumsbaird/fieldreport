-- fieldreport schema v2: reading depth (the reading category), summed per app, day, page and section. No per-visitor rows.
-- section '' is the page itself: views = page views measured, depth = sum of the furthest point reached (0-100), ms = time visible.
-- Other sections: views = page views where the section exists, reached = views where it came on screen, ms = time it was the one being read.
CREATE TABLE IF NOT EXISTS fr_reading (
  app         TEXT NOT NULL,
  day         TEXT NOT NULL,                     -- 2026-12-08
  path        TEXT NOT NULL,
  section     TEXT NOT NULL DEFAULT '',
  label       TEXT NOT NULL DEFAULT '',
  ord         INTEGER NOT NULL DEFAULT 0,        -- position on the page
  views       INTEGER NOT NULL DEFAULT 0,
  reached     INTEGER NOT NULL DEFAULT 0,
  depth       INTEGER NOT NULL DEFAULT 0,
  ms          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app, day, path, section)
);
CREATE INDEX IF NOT EXISTS fr_reading_app ON fr_reading (app, day);
