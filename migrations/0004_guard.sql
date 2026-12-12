-- fieldreport schema v4: counters for the abuse guard (config.guard). One row per counted thing and window: a visitor's
-- requests to one route in one hour (keyed by a hash of the IP address with the day and a salt), or what one app stored
-- in one UTC day. `until` is when the window ends; the cron deletes rows past it, so nothing here outlives its window.
CREATE TABLE IF NOT EXISTS fr_counts (
  k           TEXT PRIMARY KEY,
  n           INTEGER NOT NULL DEFAULT 0,
  until       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS fr_counts_until ON fr_counts (until);
