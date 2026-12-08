-- fieldreport schema v3: page snapshots (config.snapshot). The R2 key of a report's page copy; deleted with screenshots.
ALTER TABLE fr_reports ADD COLUMN snap_key TEXT;
