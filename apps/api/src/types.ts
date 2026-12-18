import type { SessionUser } from '@attendance/shared';

export interface Bindings {
  DB: D1Database;
  SELFIE_BUCKET: R2Bucket;
  BACKUP_BUCKET?: R2Bucket;
  ENVIRONMENT: string;
  COOKIE_NAME: string;
  CORS_ORIGIN: string;
  JWT_SECRET: string;
  PAYROLL_INTEGRATION_SECRET?: string;
  FILE_SIGNING_SECRET: string;
  BOOTSTRAP_SUPERADMIN_EMAIL?: string;
  BOOTSTRAP_SUPERADMIN_PASSWORD?: string;
  BOOTSTRAP_SUPERADMIN_NAME?: string;
  GITHUB_DISPATCH_TOKEN?: string;
  GITHUB_REPO?: string;
  GITHUB_REF?: string;
}

export interface AppVariables {
  session: SessionUser;
}

export interface AppEnv {
  Bindings: Bindings;
  Variables: AppVariables;
}
