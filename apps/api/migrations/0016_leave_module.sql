-- Leave Module: Superadmin feature toggle + Leave Policy + Mandatory Holidays + Employee Leave Balances + Leave Requests
ALTER TABLE settings ADD COLUMN sa_leave_control INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS leave_policies (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  el_credit_mode TEXT NOT NULL DEFAULT 'annual' CHECK (el_credit_mode IN ('annual', 'monthly')),
  el_annual_quota REAL NOT NULL DEFAULT 18,
  el_monthly_credit REAL NOT NULL DEFAULT 1.5,
  cl_credit_mode TEXT NOT NULL DEFAULT 'annual' CHECK (cl_credit_mode IN ('annual', 'monthly')),
  cl_annual_quota REAL NOT NULL DEFAULT 12,
  cl_monthly_credit REAL NOT NULL DEFAULT 1,
  ml_credit_mode TEXT NOT NULL DEFAULT 'annual' CHECK (ml_credit_mode IN ('annual', 'monthly')),
  ml_annual_quota REAL NOT NULL DEFAULT 7,
  ml_monthly_credit REAL NOT NULL DEFAULT 0.5,
  mandatory_leave_limit INTEGER NOT NULL DEFAULT 10,
  last_monthly_credit_ym TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mandatory_holidays (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  holiday_date TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, holiday_date)
);

CREATE INDEX IF NOT EXISTS idx_mandatory_holidays_tenant_year
  ON mandatory_holidays (tenant_id, year, holiday_date);

CREATE TABLE IF NOT EXISTS employee_leave_balances (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  el_allocated REAL NOT NULL DEFAULT 0,
  cl_allocated REAL NOT NULL DEFAULT 0,
  ml_allocated REAL NOT NULL DEFAULT 0,
  el_monthly_rate REAL,
  cl_monthly_rate REAL,
  ml_monthly_rate REAL,
  last_credited_ym TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, employee_id, year)
);

CREATE INDEX IF NOT EXISTS idx_emp_leave_balances_tenant_year
  ON employee_leave_balances (tenant_id, year, employee_id);

CREATE TABLE IF NOT EXISTS leave_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_type TEXT NOT NULL CHECK (leave_type IN ('el', 'cl', 'ml')),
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

CREATE INDEX IF NOT EXISTS idx_leave_requests_tenant_status
  ON leave_requests (tenant_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_leave_requests_emp_year
  ON leave_requests (tenant_id, employee_id, year, from_date DESC);
