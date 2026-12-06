import type { Bindings } from '../types.js';
import { hashSecret } from './crypto.js';

/**
 * Seeds the initial superadmin from environment vars when superadmins table is empty.
 */
export async function ensureBootstrapSuperadmin(env: Bindings): Promise<void> {
  if (!env.BOOTSTRAP_SUPERADMIN_EMAIL || !env.BOOTSTRAP_SUPERADMIN_PASSWORD) {
    return;
  }

  const countRow = await env.DB.prepare('SELECT COUNT(*) as cnt FROM superadmins').first<{ cnt: number }>();
  if (countRow && countRow.cnt > 0) {
    return;
  }

  const { hash, salt } = await hashSecret(env.BOOTSTRAP_SUPERADMIN_PASSWORD);
  await env.DB.prepare(
    `INSERT OR IGNORE INTO superadmins (id, name, email, password_hash, password_salt, active, created_at)
     VALUES (?, ?, ?, ?, ?, 1, ?)`
  )
    .bind(
      crypto.randomUUID(),
      env.BOOTSTRAP_SUPERADMIN_NAME || 'Platform Superadmin',
      env.BOOTSTRAP_SUPERADMIN_EMAIL.trim().toLowerCase(),
      hash,
      salt,
      new Date().toISOString()
    )
    .run();
}
