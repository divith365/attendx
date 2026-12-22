-- Scheduled festival / announcement greeting banners from Admin or Superadmin
CREATE TABLE IF NOT EXISTS tenant_greetings (
  id TEXT PRIMARY KEY,
  tenant_id TEXT REFERENCES tenants(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  message TEXT,
  show_date TEXT NOT NULL,
  effect TEXT NOT NULL DEFAULT 'both',
  active INTEGER NOT NULL DEFAULT 1,
  created_by_role TEXT NOT NULL,
  created_by_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tenant_greetings_date
  ON tenant_greetings(show_date, active, tenant_id);
