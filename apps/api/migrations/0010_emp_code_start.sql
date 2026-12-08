-- Configurable starting employee code for auto-incrementing employee codes
ALTER TABLE settings ADD COLUMN emp_code_start TEXT NOT NULL DEFAULT 'EMP001';
