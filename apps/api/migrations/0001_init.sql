PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS superadmins (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  failed_login_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', -- 'active' | 'suspended'
  plan TEXT NOT NULL DEFAULT 'standard',
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admins (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  pin_salt TEXT NOT NULL,
  must_change_pin INTEGER NOT NULL DEFAULT 1,
  failed_pin_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id, phone)
);

CREATE TABLE IF NOT EXISTS shifts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  earliest_in_min INTEGER NOT NULL DEFAULT 60,
  grace_late_min INTEGER NOT NULL DEFAULT 15,
  punch_out_window_min INTEGER NOT NULL DEFAULT 120,
  timeout_hours REAL NOT NULL DEFAULT 12,
  timeout_action TEXT NOT NULL DEFAULT 'flag', -- 'flag' | 'auto_close'
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  emp_code TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  pin_salt TEXT NOT NULL,
  must_change_pin INTEGER NOT NULL DEFAULT 1,
  failed_pin_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  shift_id TEXT REFERENCES shifts(id) ON DELETE SET NULL,
  face_consent_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id, phone),
  UNIQUE(tenant_id, emp_code)
);

CREATE TABLE IF NOT EXISTS employee_faces (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  descriptor_json TEXT NOT NULL,
  photo_r2_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS locations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  radius_m INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS employee_locations (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  PRIMARY KEY (employee_id, location_id)
);

CREATE TABLE IF NOT EXISTS settings (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  match_threshold REAL NOT NULL DEFAULT 0.50,
  min_gps_accuracy_m INTEGER NOT NULL DEFAULT 50,
  liveness_required INTEGER NOT NULL DEFAULT 1,
  selfie_retention_days INTEGER NOT NULL DEFAULT 90,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  ua TEXT,
  platform TEXT,
  screen TEXT,
  tz TEXT,
  language TEXT,
  dpr REAL,
  UNIQUE(tenant_id, employee_id, device_id)
);

CREATE TABLE IF NOT EXISTS punches (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  type TEXT NOT NULL, -- 'in' | 'out'
  server_time TEXT NOT NULL,
  effective_time TEXT NOT NULL,
  status TEXT NOT NULL, -- 'accepted' | 'pending' | 'rejected'
  reason TEXT,
  source TEXT NOT NULL, -- 'self' | 'admin'
  location_id TEXT REFERENCES locations(id) ON DELETE SET NULL,
  lat REAL,
  lng REAL,
  gps_accuracy_m REAL,
  distance_m REAL,
  match_score REAL,
  liveness_passed INTEGER,
  selfie_r2_key TEXT,
  device_id TEXT,
  new_device INTEGER NOT NULL DEFAULT 0,
  flags TEXT,
  reviewed_by TEXT,
  reviewed_at TEXT,
  review_note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  tenant_id TEXT REFERENCES tenants(id) ON DELETE CASCADE,
  actor_type TEXT NOT NULL, -- 'superadmin' | 'admin' | 'employee' | 'system'
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  punch_id TEXT,
  employee_id TEXT,
  old_value TEXT,
  new_value TEXT,
  reason TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admins_tenant_phone ON admins(tenant_id, phone);
CREATE INDEX IF NOT EXISTS idx_employees_tenant_active ON employees(tenant_id, active);
CREATE INDEX IF NOT EXISTS idx_employee_faces_emp ON employee_faces(tenant_id, employee_id);
CREATE INDEX IF NOT EXISTS idx_locations_tenant ON locations(tenant_id, active);
CREATE INDEX IF NOT EXISTS idx_shifts_tenant ON shifts(tenant_id);
CREATE INDEX IF NOT EXISTS idx_devices_tenant_device ON devices(tenant_id, device_id);
CREATE INDEX IF NOT EXISTS idx_punches_tenant_emp_time ON punches(tenant_id, employee_id, effective_time);
CREATE INDEX IF NOT EXISTS idx_punches_tenant_status ON punches(tenant_id, status, server_time);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_created ON audit_log(tenant_id, created_at);
