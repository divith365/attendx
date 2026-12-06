-- Configurable non-working / weekly off days per tenant (comma-separated weekday digits 0=Sun..6=Sat; default '0' Sunday)
ALTER TABLE settings ADD COLUMN weekly_off_days TEXT NOT NULL DEFAULT '0';
