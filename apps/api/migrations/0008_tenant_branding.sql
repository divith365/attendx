-- Add configurable short_name for tenant app icon branding (<ShortName> AttendX)
ALTER TABLE tenants ADD COLUMN short_name TEXT;
