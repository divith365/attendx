-- Phase 1-4: Face Quality Telemetry, Look-Alike Detection, Rollups & Per-Tenant Tuning

ALTER TABLE settings ADD COLUMN lookalike_margin REAL NOT NULL DEFAULT 0.05;
ALTER TABLE settings ADD COLUMN min_face_det_score REAL NOT NULL DEFAULT 0.50;
ALTER TABLE settings ADD COLUMN min_face_size_px INTEGER NOT NULL DEFAULT 80;
ALTER TABLE settings ADD COLUMN min_brightness INTEGER NOT NULL DEFAULT 45;
ALTER TABLE settings ADD COLUMN max_blur REAL NOT NULL DEFAULT 25;
ALTER TABLE settings ADD COLUMN audit_sample_pct INTEGER NOT NULL DEFAULT 5;
ALTER TABLE settings ADD COLUMN rereg_avg_dist_limit REAL NOT NULL DEFAULT 0.45;
ALTER TABLE settings ADD COLUMN rereg_pending_count_limit INTEGER NOT NULL DEFAULT 3;
ALTER TABLE settings ADD COLUMN rereg_spread_max REAL NOT NULL DEFAULT 0.40;
ALTER TABLE settings ADD COLUMN rereg_spread_min REAL NOT NULL DEFAULT 0.10;

ALTER TABLE punches ADD COLUMN best_distance REAL;
ALTER TABLE punches ADD COLUMN nearest_other_distance REAL;
ALTER TABLE punches ADD COLUMN nearest_other_employee_id TEXT;
ALTER TABLE punches ADD COLUMN face_det_score REAL;
ALTER TABLE punches ADD COLUMN face_size_px INTEGER;
ALTER TABLE punches ADD COLUMN brightness REAL;
ALTER TABLE punches ADD COLUMN blur_score REAL;
ALTER TABLE punches ADD COLUMN liveness_ms INTEGER;
ALTER TABLE punches ADD COLUMN phone_model TEXT;
ALTER TABLE punches ADD COLUMN platform TEXT;
ALTER TABLE punches ADD COLUMN review_outcome TEXT;
ALTER TABLE punches ADD COLUMN audit_sampled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE punches ADD COLUMN audit_result TEXT;

ALTER TABLE employee_faces ADD COLUMN best_match_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS face_stats_daily (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  punches INTEGER NOT NULL DEFAULT 0,
  accepted INTEGER NOT NULL DEFAULT 0,
  pending INTEGER NOT NULL DEFAULT 0,
  rejected INTEGER NOT NULL DEFAULT 0,
  pending_approved INTEGER NOT NULL DEFAULT 0,
  pending_rejected INTEGER NOT NULL DEFAULT 0,
  near_threshold INTEGER NOT NULL DEFAULT 0,
  avg_best_distance REAL,
  p50 REAL,
  p90 REAL,
  audit_sampled INTEGER NOT NULL DEFAULT 0,
  audit_wrong_person INTEGER NOT NULL DEFAULT 0,
  lookalike_flags INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, day)
);

CREATE TABLE IF NOT EXISTS score_hist_weekly (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  week TEXT NOT NULL,
  bucket TEXT NOT NULL,
  accepted_n INTEGER NOT NULL DEFAULT 0,
  pending_approved_n INTEGER NOT NULL DEFAULT 0,
  pending_rejected_n INTEGER NOT NULL DEFAULT 0,
  audit_wrong_n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, week, bucket)
);

CREATE TABLE IF NOT EXISTS face_stats_breakdown (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  week TEXT NOT NULL,
  dimension TEXT NOT NULL,
  key TEXT NOT NULL,
  punches INTEGER NOT NULL DEFAULT 0,
  pending_rate REAL NOT NULL DEFAULT 0,
  avg_best_distance REAL,
  PRIMARY KEY (tenant_id, week, dimension, key)
);

CREATE TABLE IF NOT EXISTS employee_face_health (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  avg_best_10 REAL,
  mismatch_10 INTEGER NOT NULL DEFAULT 0,
  trend_90d REAL,
  reg_spread REAL,
  reg_min_gap REAL,
  confusable_with TEXT,
  confusable_distance REAL,
  rereg_flag INTEGER NOT NULL DEFAULT 0,
  rereg_reason TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, employee_id)
);
