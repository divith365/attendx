import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const API_DIR = path.resolve(import.meta.dirname, '..', 'apps', 'api');

export function requireEnv(name) {
  const val = process.env[name]?.trim();
  if (!val) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
}

export function encodeR2Key(key) {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function runWrangler(args, { capture = false } = {}) {
  return execFileSync('npx', ['--no-install', 'wrangler', ...args], {
    cwd: API_DIR,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: capture ? 'utf8' : undefined,
    maxBuffer: 50 * 1024 * 1024,
  });
}

export function createR2Client({ accountId, apiToken }) {
  const baseUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets`;
  const authHeaders = {
    Authorization: `Bearer ${apiToken}`,
  };

  async function apiJson(url, init = {}) {
    const res = await fetch(url, {
      ...init,
      headers: {
        ...authHeaders,
        ...(init.headers || {}),
      },
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // Non-JSON response
    }
    return { res, text, json };
  }

  return {
    async ensureBucketExists(bucketName) {
      const check = await apiJson(`${baseUrl}/${encodeURIComponent(bucketName)}`);
      if (check.res.ok) return false;
      if (check.res.status !== 404) {
        throw new Error(
          `Failed to check R2 bucket "${bucketName}" (${check.res.status}): ${check.text}`
        );
      }

      const created = await apiJson(baseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: bucketName }),
      });
      if (!created.res.ok && created.res.status !== 409) {
        throw new Error(
          `Failed to create R2 bucket "${bucketName}" (${created.res.status}): ${created.text}`
        );
      }
      return true;
    },

    async listObjects(bucketName, prefix = '') {
      const all = [];
      let cursor = null;
      do {
        const params = new URLSearchParams({ per_page: '1000' });
        if (prefix) params.set('prefix', prefix);
        if (cursor) params.set('cursor', cursor);

        const { res, text, json } = await apiJson(
          `${baseUrl}/${encodeURIComponent(bucketName)}/objects?${params.toString()}`
        );
        if (!res.ok || !json?.success) {
          throw new Error(
            `Failed to list objects in "${bucketName}" (${res.status}): ${text}`
          );
        }
        if (Array.isArray(json.result)) {
          all.push(...json.result);
        }
        cursor = json.result_info?.is_truncated ? json.result_info?.cursor : null;
      } while (cursor);
      return all;
    },

    async getObject(bucketName, key) {
      const res = await fetch(
        `${baseUrl}/${encodeURIComponent(bucketName)}/objects/${encodeR2Key(key)}`,
        { headers: authHeaders }
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(
          `Failed to download "${bucketName}/${key}" (${res.status}): ${text}`
        );
      }
      const contentType = res.headers.get('content-type') || 'application/octet-stream';
      const buffer = Buffer.from(await res.arrayBuffer());
      return { buffer, contentType };
    },

    async putObject(bucketName, key, buffer, contentType = 'application/octet-stream') {
      const res = await fetch(
        `${baseUrl}/${encodeURIComponent(bucketName)}/objects/${encodeR2Key(key)}`,
        {
          method: 'PUT',
          headers: {
            ...authHeaders,
            'Content-Type': contentType,
          },
          body: buffer,
        }
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(
          `Failed to upload "${bucketName}/${key}" (${res.status}): ${text}`
        );
      }
    },

    async deleteObject(bucketName, key) {
      const res = await fetch(
        `${baseUrl}/${encodeURIComponent(bucketName)}/objects/${encodeR2Key(key)}`,
        {
          method: 'DELETE',
          headers: authHeaders,
        }
      );
      if (!res.ok && res.status !== 404) {
        const text = await res.text().catch(() => '');
        throw new Error(
          `Failed to delete "${bucketName}/${key}" (${res.status}): ${text}`
        );
      }
    },
  };
}

export async function runWithConcurrency(items, limit, worker) {
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

export function queryD1Json(dbName, sql, { remote = true } = {}) {
  const modeFlag = remote ? '--remote' : '--local';
  const raw = runWrangler(
    ['d1', 'execute', dbName, modeFlag, '--command', sql, '--json'],
    { capture: true }
  );
  const parsed = JSON.parse(raw);
  return parsed?.[0]?.results ?? [];
}

/**
 * Builds a DROP TABLE script ordered children-first using foreign_key_list
 * so D1 foreign-key constraints never fail mid-drop.
 */
export function buildTopologicalDropSql(dbName, { remote = true } = {}) {
  const tables = queryD1Json(
    dbName,
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%';",
    { remote }
  ).map((r) => r.name);

  if (tables.length === 0) return '';

  const childrenByParent = new Map(tables.map((t) => [t, new Set()]));
  for (const table of tables) {
    const escaped = table.replace(/"/g, '""');
    const fks = queryD1Json(dbName, `PRAGMA foreign_key_list("${escaped}");`, { remote });
    for (const fk of fks) {
      if (fk.table && fk.table !== table && childrenByParent.has(fk.table)) {
        childrenByParent.get(fk.table).add(table);
      }
    }
  }

  const dropOrder = [];
  const remaining = new Set(tables);
  while (remaining.size > 0) {
    let progressed = false;
    for (const table of remaining) {
      const activeChildren = [...childrenByParent.get(table)].filter((c) => remaining.has(c));
      if (activeChildren.length === 0) {
        dropOrder.push(table);
        remaining.delete(table);
        progressed = true;
      }
    }
    if (!progressed) {
      throw new Error(`Cannot resolve foreign key drop order for: ${[...remaining].join(', ')}`);
    }
  }

  return dropOrder
    .map((name) => `DROP TABLE IF EXISTS "${name.replace(/"/g, '""')}";`)
    .join('\n');
}

export function formatUtcStamp(date = new Date()) {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  const datePart = iso.slice(0, 10);
  const monthPart = iso.slice(0, 7);
  const timePart = iso.slice(11, 19).replace(/:/g, '');
  return {
    datePart,
    monthPart,
    stamp: `${datePart}_${timePart}`,
  };
}

export function ensureDirClean(dirPath) {
  fs.rmSync(dirPath, { recursive: true, force: true });
  fs.mkdirSync(dirPath, { recursive: true });
}
