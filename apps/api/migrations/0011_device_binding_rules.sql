-- Anti-proxy device binding and new-device approval rules
ALTER TABLE settings ADD COLUMN block_shared_device INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN require_device_approval INTEGER NOT NULL DEFAULT 1;
