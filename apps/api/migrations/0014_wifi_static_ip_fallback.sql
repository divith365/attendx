-- Superadmin gate for Office Wi-Fi Static IP fallback and per-location allowed IPv4/IPv6/CIDR list
ALTER TABLE settings ADD COLUMN sa_wifi_ip_control INTEGER NOT NULL DEFAULT 0;
ALTER TABLE locations ADD COLUMN static_ips TEXT;
