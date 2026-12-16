CREATE TABLE attendx_payroll_connections (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  payroll_company_id TEXT UNIQUE,
  pairing_hash TEXT UNIQUE,
  pairing_expires_at INTEGER
);

CREATE TABLE attendx_payroll_employees (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  payroll_company_id TEXT NOT NULL,
  payroll_employee_id TEXT NOT NULL,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  PRIMARY KEY (tenant_id, payroll_company_id, payroll_employee_id),
  UNIQUE (tenant_id, employee_id)
);
