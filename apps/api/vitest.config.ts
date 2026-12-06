import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig(async () => {
  const migrationsPath = path.join(import.meta.dirname, 'migrations');
  const migrations = await readD1Migrations(migrationsPath);

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.toml' },
        miniflare: {
          bindings: {
            ENVIRONMENT: 'development',
            JWT_SECRET: 'test-jwt-secret-32-bytes-minimum',
            FILE_SIGNING_SECRET: 'test-file-secret-32-bytes-minimum',
            BOOTSTRAP_SUPERADMIN_EMAIL: 'superadmin@attendance.local',
            BOOTSTRAP_SUPERADMIN_PASSWORD: 'ChangeMe123!',
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: {
      setupFiles: ['./test/apply-migrations.ts'],
    },
  };
});
