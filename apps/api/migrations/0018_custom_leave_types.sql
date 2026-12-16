-- Custom Leave Types + Customizable Labels for Built-in Leave Types

ALTER TABLE leave_policies ADD COLUMN el_label TEXT NOT NULL DEFAULT 'Earned Leave';
ALTER TABLE leave_policies ADD COLUMN el_short TEXT NOT NULL DEFAULT 'EL';
ALTER TABLE leave_policies ADD COLUMN cl_label TEXT NOT NULL DEFAULT 'Casual Leave';
ALTER TABLE leave_policies ADD COLUMN cl_short TEXT NOT NULL DEFAULT 'CL';
ALTER TABLE leave_policies ADD COLUMN ml_label TEXT NOT NULL DEFAULT 'Medical Leave';
ALTER TABLE leave_policies ADD COLUMN ml_short TEXT NOT NULL DEFAULT 'ML';
ALTER TABLE leave_policies ADD COLUMN menstrual_label TEXT NOT NULL DEFAULT 'Menstrual Leave (Women)';
ALTER TABLE leave_policies ADD COLUMN menstrual_short TEXT NOT NULL DEFAULT 'MENS';

CREATE TABLE IF NOT EXISTS custom_leave_types (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  short_name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT 'purple',
  credit_mode TEXT NOT NULL DEFAULT 'annual' CHECK (credit_mode IN ('annual', 'monthly')),
  annual_quota REAL NOT NULL DEFAULT 0,
  monthly_credit REAL NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, code)
);

CREATE INDEX IF NOT EXISTS idx_custom_leave_types_tenant
  ON custom_leave_types (tenant_id, is_active, sort_order, created_at);

CREATE TABLE IF NOT EXISTS employee_custom_leave_balances (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_type_id TEXT NOT NULL REFERENCES custom_leave_types(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  allocated REAL NOT NULL DEFAULT 0,
  monthly_rate REAL,
  last_credited_ym TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, employee_id, leave_type_id, year)
);

CREATE INDEX IF NOT EXISTS idx_emp_custom_leave_balances
  ON employee_custom_leave_balances (tenant_id, year, employee_id);

-- Recreate leave_requests without the hardcoded 4-type CHECK so custom leave type codes work
CREATE TABLE leave_requests_new (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_type TEXT NOT NULL,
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
