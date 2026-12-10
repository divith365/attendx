-- 3-tier GPS & Photo verification controls (Superadmin -> Tenant Admin -> Employee)
ALTER TABLE settings ADD COLUMN sa_gps_control INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN sa_photo_control INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN gps_required INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN photo_required INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN emp_gps_override INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN emp_photo_override INTEGER NOT NULL DEFAULT 0;

ALTER TABLE employees ADD COLUMN gps_required INTEGER;
ALTER TABLE employees ADD COLUMN photo_required INTEGER;
