-- Add optional tenant profile metadata (address, GST number, R2 logo key)
ALTER TABLE tenants ADD COLUMN address TEXT;
ALTER TABLE tenants ADD COLUMN gst_number TEXT;
ALTER TABLE tenants ADD COLUMN logo_r2_key TEXT;
