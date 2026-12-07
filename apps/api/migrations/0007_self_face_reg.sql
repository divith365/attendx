-- Add remote self-registration toggle, face approval status & quality score, and admin re-registration request flag
ALTER TABLE settings ADD COLUMN allow_self_face_reg INTEGER NOT NULL DEFAULT 0;
ALTER TABLE employee_faces ADD COLUMN status TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE employee_faces ADD COLUMN quality_score INTEGER;
ALTER TABLE employees ADD COLUMN rereg_requested INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_employee_faces_status ON employee_faces(tenant_id, employee_id, status);
