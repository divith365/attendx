-- Turn off coworker look-alike full-tenant scans by default to stay well within D1 Free Tier limits.
-- Tenants can opt in explicitly by setting lookalike_margin > 0 in superadmin face-health tuning.
UPDATE settings SET lookalike_margin = 0 WHERE lookalike_margin = 0.05;
