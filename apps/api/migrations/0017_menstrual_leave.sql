-- Add optional employee gender & Menstrual Leave (monthly toggle for women employees)
ALTER TABLE employees ADD COLUMN gender TEXT;

ALTER TABLE leave_policies ADD COLUMN menstrual_leave_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE leave_policies ADD COLUMN menstrual_monthly_credit REAL NOT NULL DEFAULT 1;

ALTER TABLE employee_leave_balances ADD COLUMN menstrual_allocated REAL NOT NULL DEFAULT 0;
ALTER TABLE employee_leave_balances ADD COLUMN menstrual_monthly_rate REAL;

CREATE TABLE leave_requests_new (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_type TEXT NOT NULL CHECK (leave_type IN ('el', 'cl', 'ml', 'menstrual')),
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  year INTEGER NOT NULL,
  days_count REAL NOT NULL,
  calendar_days INTEGER NOT NULL,
  is_half_day INTEGER NOT NULL DEFAULT 0,
  half_day_session TEXT CHECK (half_day_session IN ('first_half', 'second_half')),
  excluded_days_note TEXT,
  apply_comment TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  review_comment TEXT,
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO leave_requests_new
  (id, tenant_id, employee_id, leave_type, from_date, to_date, year, days_count, calendar_days, is_half_day, half_day_session, excluded_days_note, apply_comment, status, review_comment, reviewed_by, reviewed_at, created_at, updated_at)
SELECT
  id, tenant_id, employee_id, leave_type, from_date, to_date, year, days_count, calendar_days, is_half_day, half_day_session, excluded_days_note, apply_comment, status, review_comment, reviewed_by, reviewed_at, created_at, updated_at
FROM leave_requests;

DROP TABLE leave_requests;
ALTER TABLE leave_requests_new RENAME TO leave_requests;

CREATE INDEX IF NOT EXISTS idx_leave_requests_tenant_status
  ON leave_requests (tenant_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_leave_requests_emp_year
  ON leave_requests (tenant_id, employee_id, year, from_date DESC);
