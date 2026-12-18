import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  createR2Client,
  ensureDirClean,
  formatUtcStamp,
  requireEnv,
  runWithConcurrency,
  runWrangler,
} from './backup-lib.mjs';

async function main() {
  const accountId = requireEnv('CLOUDFLARE_ACCOUNT_ID');
  const apiToken = requireEnv('CLOUDFLARE_API_TOKEN');
  const dbName = process.env.D1_DATABASE_NAME?.trim() || 'attendance-db';
  const sourceBucket = process.env.SOURCE_R2_BUCKET?.trim() || 'attendance-selfies';
  const backupBucket = process.env.BACKUP_R2_BUCKET?.trim() || 'attendance-backups';
  const scope = (process.env.BACKUP_SCOPE?.trim() || 'both').toLowerCase();
  const retentionDays = Math.max(1, Number(process.env.RETENTION_DAYS || '30') || 30);
  const includeDailySelfies =
    (process.env.BACKUP_INCLUDE_DAILY_SELFIES?.trim() || 'false').toLowerCase() === 'true';

  if (!['both', 'db_only', 'photos_only'].includes(scope)) {
    throw new Error(`Invalid BACKUP_SCOPE "${scope}". Expected both, db_only, or photos_only.`);
  }

  const r2 = createR2Client({ accountId, apiToken });
  const createdBucket = await r2.ensureBucketExists(backupBucket);
  if (createdBucket) {
    console.log(`Created R2 backup bucket "${backupBucket}".`);
  }

  const now = new Date();
  const { monthPart, stamp } = formatUtcStamp(now);
  const workDir = path.join(os.tmpdir(), `attendx-backup-${stamp}`);
  ensureDirClean(workDir);

  try {
    if (scope === 'both' || scope === 'db_only') {
      console.log(`Exporting D1 database "${dbName}"...`);
      const rawSqlPath = path.join(workDir, `${dbName}.sql`);
      runWrangler(['d1', 'export', dbName, '--remote', '--output', rawSqlPath]);

      const rawSql = fs.readFileSync(rawSqlPath);
      const gzBuffer = zlib.gzipSync(rawSql, { level: 9 });
      const dailyKey = `db/daily/${dbName}-${stamp}.sql.gz`;
      await r2.putObject(backupBucket, dailyKey, gzBuffer, 'application/gzip');
      console.log(
        `Uploaded daily D1 backup: ${dailyKey} (${(rawSql.length / 1024).toFixed(1)} KiB SQL -> ${(gzBuffer.length / 1024).toFixed(1)} KiB gzip)`
      );

      // Keep a monthly snapshot (1 per month, never auto-pruned) so records older than 90-day cron purge remain archived.
      const monthlyKey = `db/monthly/${dbName}-${monthPart}.sql.gz`;
      const existingMonthly = await r2.listObjects(backupBucket, monthlyKey);
      if (!existingMonthly.some((obj) => obj.key === monthlyKey)) {
        await r2.putObject(backupBucket, monthlyKey, gzBuffer, 'application/gzip');
        console.log(`Uploaded monthly D1 archive: ${monthlyKey}`);
      }

      // Prune daily backups older than retentionDays
      const cutoffMs = now.getTime() - retentionDays * 86_400_000;
      const dailyObjects = await r2.listObjects(backupBucket, `db/daily/${dbName}-`);
      let pruned = 0;
      for (const obj of dailyObjects) {
        if (obj.key === dailyKey) continue;
        const m = obj.key.match(/(\d{4}-\d{2}-\d{2})_(\d{6})\.sql\.gz$/);
        const objTimeMs = m
          ? Date.parse(`${m[1]}T${m[2].slice(0, 2)}:${m[2].slice(2, 4)}:${m[2].slice(4, 6)}Z`)
          : Date.parse(obj.last_modified || '');
        if (Number.isFinite(objTimeMs) && objTimeMs < cutoffMs) {
          await r2.deleteObject(backupBucket, obj.key);
          pruned++;
        }
      }
      if (pruned > 0) {
        console.log(`Pruned ${pruned} daily backup(s) older than ${retentionDays} days.`);
      }
    }

    if (scope === 'both' || scope === 'photos_only') {
      console.log(
        `Listing files in "${sourceBucket}" and "${backupBucket}/files/" (includeDailySelfies=${includeDailySelfies})...`
      );
      const [allSourceObjects, backedUpObjects] = await Promise.all([
        r2.listObjects(sourceBucket),
        r2.listObjects(backupBucket, 'files/'),
      ]);

      const sourceObjects = includeDailySelfies
        ? allSourceObjects
        : allSourceObjects.filter((obj) => !obj.key.includes('/selfies/'));
      const skippedDailySelfies = allSourceObjects.length - sourceObjects.length;

      const backedUpByKey = new Map();
      for (const obj of backedUpObjects) {
        const originalKey = obj.key.startsWith('files/') ? obj.key.slice('files/'.length) : obj.key;
        backedUpByKey.set(originalKey, obj);
      }

      const toCopy = sourceObjects.filter((src) => {
        const existing = backedUpByKey.get(src.key);
        if (!existing) return true;
        if (existing.size !== src.size) return true;
        if (src.etag && existing.etag && src.etag !== existing.etag) return true;
        return false;
      });

      console.log(
        `R2 files: ${sourceObjects.length} selected (${skippedDailySelfies} daily punch selfies skipped), ${sourceObjects.length - toCopy.length} already backed up, ${toCopy.length} to copy.`
      );

      let copied = 0;
      await runWithConcurrency(toCopy, 5, async (obj) => {
        const { buffer, contentType } = await r2.getObject(sourceBucket, obj.key);
        await r2.putObject(backupBucket, `files/${obj.key}`, buffer, contentType);
        copied++;
        if (copied % 50 === 0 || copied === toCopy.length) {
          console.log(`Copied ${copied}/${toCopy.length} R2 files...`);
        }
      });
    }

    console.log('Backup completed successfully.');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Backup failed:', err);
  process.exit(1);
});
