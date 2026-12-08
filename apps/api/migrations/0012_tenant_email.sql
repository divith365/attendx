-- Add optional tenant contact email for billing and correspondence
ALTER TABLE tenants ADD COLUMN email TEXT;
