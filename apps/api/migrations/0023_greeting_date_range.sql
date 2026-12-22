-- Support date range (show_date .. end_date) for scheduled greetings
ALTER TABLE tenant_greetings ADD COLUMN end_date TEXT;

UPDATE tenant_greetings SET end_date = show_date WHERE end_date IS NULL;

CREATE INDEX IF NOT EXISTS idx_tenant_greetings_range
  ON tenant_greetings(show_date, end_date, active, tenant_id);
