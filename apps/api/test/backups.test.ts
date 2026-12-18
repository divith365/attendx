import { SELF, env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  dispatchGithubWorkflow,
  fetchWorkflowRunJobs,
  fetchWorkflowRuns,
  listDbBackupSnapshots,
} from '../src/lib/github-actions.js';

class CookieJar {
  private cookies = new Map<string, string>();

  capture(res: Response) {
    const raw = res.headers.get('set-cookie');
    if (!raw) return;
    const firstPair = raw.split(';')[0];
    const eq = firstPair.indexOf('=');
    if (eq > 0) {
      const name = firstPair.slice(0, eq).trim();
      const val = firstPair.slice(eq + 1).trim();
      if (!val || raw.includes('Max-Age=0')) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
  }

  header(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }
}

async function apiFetch(
  path: string,
  jar: CookieJar,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  const cookieHeader = jar.header();
  if (cookieHeader) {
    headers.set('Cookie', cookieHeader);
  }
  const res = await SELF.fetch(`https://example.com${path}`, {
    ...init,
    headers,
  });
  jar.capture(res);
  return res;
}

describe('Superadmin Backup & Restore routes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('requires superadmin auth, lists/downloads/deletes R2 snapshots, and enforces token/validation', async () => {
    const anonJar = new CookieJar();
    const unauthRes = await apiFetch('/api/superadmin/backups/status', anonJar);
    expect(unauthRes.status).toBe(401);

    const saJar = new CookieJar();
    const loginRes = await apiFetch('/api/auth/superadmin/login', saJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'superadmin@attendance.local',
        password: 'ChangeMe123!',
      }),
    });
    expect(loginRes.status).toBe(200);

    // Seed R2 backup bucket with daily, monthly, pre-restore, and non-db files
    const testEnv = env as unknown as { DB: D1Database; BACKUP_BUCKET: R2Bucket };
    const bucket = testEnv.BACKUP_BUCKET;
    const dailyKey = 'db/daily/attendance-db-2026-12-18_203000.sql.gz';
    const monthlyKey = 'db/monthly/attendance-db-2026-12.sql.gz';
    const preRestoreKey = 'db/pre-restore/attendance-db-pre-restore-2026-12-18_210000.sql.gz';

    await bucket.put(dailyKey, new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 1, 2, 3]));
    await bucket.put(monthlyKey, new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 4, 5]));
    await bucket.put(preRestoreKey, new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 6]));
    await bucket.put('files/tenant-1/faces/emp-1.jpg', new Uint8Array([0xff, 0xd8]));

    const statusRes = await apiFetch('/api/superadmin/backups/status', saJar);
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      configured: boolean;
      repo: string;
      snapshots: Array<{ key: string; tier: string; size: number }>;
    };
    expect(statusJson.configured).toBe(false);
    expect(statusJson.repo).toBe('divith365/attendx');
    expect(statusJson.snapshots.map((s) => s.key)).toContain(dailyKey);
    expect(statusJson.snapshots.map((s) => s.key)).toContain(monthlyKey);
    expect(statusJson.snapshots.map((s) => s.key)).toContain(preRestoreKey);
    expect(statusJson.snapshots.some((s) => s.key.startsWith('files/'))).toBe(false);

    // Download valid snapshot
    const dlRes = await apiFetch(
      `/api/superadmin/backups/snapshots/download?key=${encodeURIComponent(dailyKey)}`,
      saJar
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-type')).toBe('application/gzip');
    expect(dlRes.headers.get('content-disposition')).toContain(
      'attendance-db-2026-12-18_203000.sql.gz'
    );

    // Reject path traversal & invalid keys
    const badDl = await apiFetch(
      `/api/superadmin/backups/snapshots/download?key=${encodeURIComponent('db/../secret.sql.gz')}`,
      saJar
    );
    expect(badDl.status).toBe(400);

    const badDel = await apiFetch(
      `/api/superadmin/backups/snapshots?key=${encodeURIComponent('files/tenant-1/faces/emp-1.jpg')}`,
      saJar,
      { method: 'DELETE' }
    );
    expect(badDel.status).toBe(400);

    // Delete daily snapshot and verify audit log + 404 on second delete
    const delRes = await apiFetch(
      `/api/superadmin/backups/snapshots?key=${encodeURIComponent(dailyKey)}`,
      saJar,
      { method: 'DELETE' }
    );
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as { ok: boolean; deleted: string };
    expect(delJson).toEqual({ ok: true, deleted: dailyKey });

    const delAgain = await apiFetch(
      `/api/superadmin/backups/snapshots?key=${encodeURIComponent(dailyKey)}`,
      saJar,
      { method: 'DELETE' }
    );
    expect(delAgain.status).toBe(404);

    const auditRow = await testEnv.DB.prepare(
      "SELECT action, new_value FROM audit_log WHERE action = 'superadmin_delete_backup' ORDER BY created_at DESC LIMIT 1"
    ).first<{ action: string; new_value: string }>();
    expect(auditRow?.action).toBe('superadmin_delete_backup');
    expect(auditRow?.new_value).toContain(dailyKey);

    // Trigger returns 503 cleanly when GITHUB_DISPATCH_TOKEN is missing
    const trigRes = await apiFetch('/api/superadmin/backups/trigger', saJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'both', retention_days: 30, include_daily_selfies: false }),
    });
    expect(trigRes.status).toBe(503);

    const restoreRes = await apiFetch('/api/superadmin/backups/restore', saJar, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirm: 'RESTORE',
        scope: 'db_only',
        db_backup_key: 'latest',
        target_db: 'attendance-db',
      }),
    });
    expect(restoreRes.status).toBe(503);
  });

  it('dispatches GitHub workflows and parses runs/jobs via GitHub API helpers', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/dispatches') && init?.method === 'POST') {
        return new Response(null, { status: 204 });
      }
      if (url.includes('/actions/workflows/backup.yml/runs')) {
        return new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 9001,
                name: 'Backup AttendX (D1 + R2 Photos)',
                run_number: 12,
                status: 'in_progress',
                conclusion: null,
                event: 'workflow_dispatch',
                created_at: '2026-12-18T12:00:00Z',
                updated_at: '2026-12-18T12:00:30Z',
                run_started_at: '2026-12-18T12:00:05Z',
                html_url: 'https://github.com/divith365/attendx/actions/runs/9001',
                head_branch: 'main',
                actor: { login: 'divith365' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/actions/runs/9001/jobs')) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 501,
                name: 'backup',
                status: 'in_progress',
                conclusion: null,
                started_at: '2026-12-18T12:00:05Z',
                completed_at: null,
                html_url: 'https://github.com/divith365/attendx/actions/runs/9001/job/501',
                steps: [
                  {
                    name: 'Run D1 and R2 backup to attendance-backups',
                    status: 'in_progress',
                    conclusion: null,
                    number: 4,
                    started_at: '2026-12-18T12:00:20Z',
                    completed_at: null,
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('Not found', { status: 404 });
    });

    vi.stubGlobal('fetch', fetchMock);

    await dispatchGithubWorkflow('ghp_test', 'divith365/attendx', 'backup.yml', 'main', {
      scope: 'both',
      retention_days: '30',
      include_daily_selfies: 'false',
    });

    const runs = await fetchWorkflowRuns('ghp_test', 'divith365/attendx', 'backup.yml', 5);
    expect(runs).toHaveLength(1);
    expect(runs[0].id).toBe(9001);
    expect(runs[0].status).toBe('in_progress');
    expect(runs[0].actor_login).toBe('divith365');

    const jobs = await fetchWorkflowRunJobs('ghp_test', 'divith365/attendx', 9001);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].steps[0].name).toContain('Run D1 and R2 backup');

    const bucket = (env as unknown as { BACKUP_BUCKET: R2Bucket }).BACKUP_BUCKET;
    const snapshots = await listDbBackupSnapshots(bucket);
    expect(snapshots.some((s) => s.tier === 'monthly')).toBe(true);
  });
});
