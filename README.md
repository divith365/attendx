# FaceFence Attendance — Multi-Tenant SaaS PWA

Multi-tenant Face + Geofence Attendance Progressive Web App built for **Cloudflare Workers, D1, R2, Cron Triggers, and Cloudflare Pages**.

## Roles & Multi-Tenant Architecture

1. **Platform Superadmin (`/superadmin`)**
   - Provisions and suspends/activates tenant organizations (`tenants` table).
   - Creates and resets PINs for Tenant Admins.
   - Views cross-tenant platform metrics and audit logs.
2. **Tenant Admin (`/admin`)**
   - Strictly isolated to their `tenant_id`.
   - Registers employees with 3–5 face photos (single-face check via `@vladmandic/face-api`) and explicit biometric consent.
   - Manages geofence locations, shifts (including `timeout_hours` and `timeout_action`), and tenant rules (`match_threshold`, `min_gps_accuracy_m`, `liveness_required`, `selfie_retention_days`).
   - Reviews pending punches (`face_mismatch`) side-by-side against registered photos, records manual punches, edits `effective_time` (preserving `server_time` with required audit reason), views device histories & shared-device reports, and exports CSV reports.
3. **Employee (`/employee`)**
   - Logs in with organization slug + phone + PIN (PBKDF2-SHA256, 5-attempt 15m lockout, forced first-login PIN change).
   - Punches In/Out with high-accuracy GPS, MediaPipe `FaceLandmarker` liveness challenge (blink / head turn, 3 attempts x 10s), `@vladmandic/face-api` descriptor matching, persistent Device ID (`IndexedDB` + `localStorage`), and compressed JPEG selfie upload.

## Workspace Structure

- `packages/shared` — Shared domain types, Haversine geofence checker, UTC/IANA timezone & shift evaluators, CSV builder.
- `apps/api` — Cloudflare Worker (Hono + D1 + R2 + Cron Trigger `*/15 * * * *`).
- `apps/web` — Next.js App Router PWA (`output: 'export'` for Cloudflare Pages) + Service Worker caching app shell and self-hosted ML models under `public/models/`.

## Local Development

```bash
# 1. Install dependencies
npm install

# 2. Apply local D1 migrations
npm run db:migrate:local --workspace=apps/api

# 3. Start Cloudflare Worker API on http://127.0.0.1:8787
npm run dev:api

# 4. Start Next.js PWA on http://localhost:3000 (proxies /api/* to :8787)
npm run dev:web
```

Default dev bootstrap Superadmin (configured in `apps/api/wrangler.toml`):
- URL: `http://localhost:3000/superadmin/login`
- Email: `superadmin@attendance.local`
- Password: `ChangeMe123!`

## Testing & Verification

```bash
npm test
npm run typecheck
npm run build
```

## Production Deployment (Cloudflare)

1. Create D1 database and R2 bucket, and update `database_id` in `apps/api/wrangler.toml`.
2. Set production secrets on the Worker:
   - `wrangler secret put JWT_SECRET`
   - `wrangler secret put FILE_SIGNING_SECRET`
   - `wrangler secret put BOOTSTRAP_SUPERADMIN_PASSWORD`
3. Apply remote D1 migrations (`npm run db:migrate:remote --workspace=apps/api`) and deploy the Worker (`npm run deploy --workspace=apps/api`).
4. Build `apps/web` (`npm run build --workspace=apps/web`) and deploy `apps/web/out` to Cloudflare Pages (with `/api/*` routed to the Worker on the same domain so `SameSite=Strict` cookies work seamlessly).
