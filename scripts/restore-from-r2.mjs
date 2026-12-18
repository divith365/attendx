import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  buildTopologicalDropSql,
  createR2Client,
  ensureDirClean,
  formatUtcStamp,
  requireEnv,
  runWithConcurrency,
  runWrangler,
} from './backup-lib.mjs';

async function resolveBackupKey(r2, backupBucket, requestedKey, dbName) {
  if (requestedKey && requestedKey !== 'latest') {
    return requestedKey;
  }

  const [daily, monthly] = await Promise.all([
    r2.listObjects(backupBucket, `db/daily/${dbName}-`),
    r2.listObjects(backupBucket, `db/monthly/${dbName}-`),
  ]);

  const candidates = [...daily, ...monthly]
    .filter((o) => o.key.endsWith('.sql.gz'))
    .sort((a, b) => {
      const ta = Date.parse(a.last_modified || '') || 0;
      const tb = Date.parse(b.last_modified || '') || 0;
      if (tb !== ta) return tb - ta;
      return b.key.localeCompare(a.key);
    });

  if (candidates.length === 0) {
    throw new Error(`No D1 backups found in "${backupBucket}" for "${dbName}".`);
  }
  return candidates[0].key;
}

async function main() {
  const confirm = process.env.RESTORE_CONFIRM?.trim();
  if (confirm !== 'RESTORE') {
    throw new Error('Restore aborted: RESTORE_CONFIRM must equal "RESTORE".');
  }

  const accountId = requireEnv('CLOUDFLARE_ACCOUNT_ID');
  const apiToken = requireEnv('CLOUDFLARE_API_TOKEN');
  const targetDb = process.env.TARGET_DB?.trim() || 'attendance-db';
  const targetBucket = process.env.SOURCE_R2_BUCKET?.trim() || 'attendance-selfies';
  const backupBucket = process.env.BACKUP_R2_BUCKET?.trim() || 'attendance-backups';
  const scope = (process.env.RESTORE_SCOPE?.trim() || 'both').toLowerCase();
  const requestedKey = process.env.DB_BACKUP_KEY?.trim() || 'latest';

  if (!['both', 'db_only', 'photos_only'].includes(scope)) {
    throw new Error(`Invalid RESTORE_SCOPE "${scope}". Expected both, db_only, or photos_only.`);
  }

  const r2 = createR2Client({ accountId, apiToken });
  const { stamp } = formatUtcStamp(new Date());
  const workDir = path.join(os.tmpdir(), `attendx-restore-${stamp}`);
  ensureDirClean(workDir);

  try {
    if (scope === 'both' || scope === 'db_only') {
      const key = await resolveBackupKey(r2, backupBucket, requestedKey, 'attendance-db');
      console.log(`Downloading D1 backup "${backupBucket}/${key}"...`);
      const { buffer: gzBuffer } = await r2.getObject(backupBucket, key);
      const sqlBuffer = zlib.gunzipSync(gzBuffer);
      const restoreSqlPath = path.join(workDir, 'restore.sql');
      fs.writeFileSync(restoreSqlPath, sqlBuffer);
      console.log(`Decompressed SQL (${(sqlBuffer.length / 1024).toFixed(1)} KiB).`);

      // Inspect existing tables and create a pre-restore safety backup before wiping targetDb
      const dropSql = buildTopologicalDropSql(targetDb, { remote: true });
      if (dropSql) {
        const preRestorePath = path.join(workDir, 'pre-restore.sql');
        console.log(`Taking pre-restore safety snapshot of "${targetDb}"...`);
        runWrangler(['d1', 'export', targetDb, '--remote', '--output', preRestorePath]);
        const preRestoreGz = zlib.gzipSync(fs.readFileSync(preRestorePath), { level: 9 });
        const preRestoreKey = `db/pre-restore/${targetDb}-pre-restore-${stamp}.sql.gz`;
        await r2.putObject(backupBucket, preRestoreKey, preRestoreGz, 'application/gzip');
        console.log(`Saved pre-restore snapshot: ${backupBucket}/${preRestoreKey}`);

        const dropSqlPath = path.join(workDir, 'drop-existing.sql');
        fs.writeFileSync(dropSqlPath, dropSql);
        console.log(`Dropping existing tables in "${targetDb}"...`);
        runWrangler(['d1', 'execute', targetDb, '--remote', '--file', dropSqlPath, '-y']);
      }

      console.log(`Importing backup into "${targetDb}"...`);
      runWrangler(['d1', 'execute', targetDb, '--remote', '--file', restoreSqlPath, '-y']);

      console.log(`Checking migration ledger on "${targetDb}"...`);
      runWrangler(['d1', 'migrations', 'list', targetDb, '--remote']);
    }

    if (scope === 'both' || scope === 'photos_only') {
      await r2.ensureBucketExists(targetBucket);
      console.log(`Listing backed up photos in "${backupBucket}/files/"...`);
      const [backupFiles, liveFiles] = await Promise.all([
        r2.listObjects(backupBucket, 'files/'),
        r2.listObjects(targetBucket),
      ]);

      const liveByKey = new Map(liveFiles.map((obj) => [obj.key, obj]));
      const toRestore = backupFiles
        .filter((obj) => obj.key.startsWith('files/') && obj.key.length > 'files/'.length)
        .map((obj) => ({
          backupKey: obj.key,
          targetKey: obj.key.slice('files/'.length),
          size: obj.size,
          etag: obj.etag,
        }))
        .filter((item) => {
          const existing = liveByKey.get(item.targetKey);
          if (!existing) return true;
          if (existing.size !== item.size) return true;
          if (item.etag && existing.etag && item.etag !== existing.etag) return true;
          return false;
        });

      console.log(
        `R2 photos restore: ${backupFiles.length} archived, ${toRestore.length} missing/changed to restore into "${targetBucket}".`
      );

      let restored = 0;
      await runWithConcurrency(toRestore, 5, async (item) => {
        const { buffer, contentType } = await r2.getObject(backupBucket, item.backupKey);
        await r2.putObject(targetBucket, item.targetKey, buffer, contentType);
        restored++;
        if (restored % 50 === 0 || restored === toRestore.length) {
          console.log(`Restored ${restored}/${toRestore.length} R2 files...`);
        }
      });
    }

    console.log('Restore completed successfully.');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Restore failed:', err);
  process.exit(1);
});
