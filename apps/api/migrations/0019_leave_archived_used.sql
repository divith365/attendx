-- Preserve deducted leave days when completed/approved leave requests are bulk-deleted to save space

ALTER TABLE employee_leave_balances ADD COLUMN el_archived_used REAL NOT NULL DEFAULT 0;
ALTER TABLE employee_leave_balances ADD COLUMN cl_archived_used REAL NOT NULL DEFAULT 0;
ALTER TABLE employee_leave_balances ADD COLUMN ml_archived_used REAL NOT NULL DEFAULT 0;
ALTER TABLE employee_leave_balances ADD COLUMN menstrual_archived_used REAL NOT NULL DEFAULT 0;

ALTER TABLE employee_custom_leave_balances ADD COLUMN archived_used REAL NOT NULL DEFAULT 0;
