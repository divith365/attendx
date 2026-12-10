-- Company-wide optional Half-Day / Full-Day attendance classification rules
ALTER TABLE settings ADD COLUMN half_day_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN half_day_hours REAL NOT NULL DEFAULT 4;
ALTER TABLE settings ADD COLUMN full_day_hours REAL NOT NULL DEFAULT 8;
