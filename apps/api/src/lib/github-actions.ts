export interface WorkflowStepSummary {
  name: string;
  status: string;
  conclusion: string | null;
  number: number;
  started_at: string | null;
  completed_at: string | null;
}

export interface WorkflowJobSummary {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  html_url: string | null;
  steps: WorkflowStepSummary[];
}

export interface WorkflowRunSummary {
  id: number;
  workflow_file: string;
  name: string;
  run_number: number;
  status: string;
  conclusion: string | null;
  event: string;
  created_at: string;
  updated_at: string;
  run_started_at: string | null;
  html_url: string;
  actor_login: string | null;
  head_branch: string | null;
  jobs?: WorkflowJobSummary[];
}

export interface BackupSnapshotItem {
  key: string;
  tier: 'daily' | 'monthly' | 'pre-restore' | 'other';
  filename: string;
  size: number;
  uploaded: string;
}

const GITHUB_API_BASE = 'https://api.github.com';

function buildHeaders(token: string, withJsonBody = false): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'AttendX-Superadmin-Console',
  };
  if (withJsonBody) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

export function normalizeGithubRepo(repo?: string): string {
  const trimmed = (repo || 'divith365/attendx').trim();
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(trimmed)) {
    throw new Error('Invalid GITHUB_REPO format; expected owner/repo');
  }
  return trimmed;
}

export async function fetchWorkflowRuns(
  token: string,
  repo: string,
  workflowFile: string,
  perPage = 10
): Promise<WorkflowRunSummary[]> {
  const url = `${GITHUB_API_BASE}/repos/${repo}/actions/workflows/${encodeURIComponent(
    workflowFile
  )}/runs?per_page=${perPage}`;
  const res = await fetch(url, { headers: buildHeaders(token) });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`GitHub runs error (${res.status}): ${text.slice(0, 200)}`);
  }
  const data = (await res.json()) as {
    workflow_runs?: Array<{
      id: number;
      name?: string;
      run_number?: number;
      status?: string;
      conclusion?: string | null;
      event?: string;
      created_at?: string;
      updated_at?: string;
      run_started_at?: string | null;
      html_url?: string;
      head_branch?: string | null;
      actor?: { login?: string } | null;
    }>;
  };

  return (data.workflow_runs || []).map((r) => ({
    id: r.id,
    workflow_file: workflowFile,
    name: r.name || workflowFile,
    run_number: r.run_number ?? 0,
    status: r.status || 'unknown',
    conclusion: r.conclusion ?? null,
    event: r.event || 'unknown',
    created_at: r.created_at || '',
    updated_at: r.updated_at || '',
    run_started_at: r.run_started_at ?? null,
    html_url: r.html_url || `https://github.com/${repo}/actions`,
    actor_login: r.actor?.login ?? null,
    head_branch: r.head_branch ?? null,
  }));
}

export async function fetchWorkflowRunJobs(
  token: string,
  repo: string,
  runId: number
): Promise<WorkflowJobSummary[]> {
  const url = `${GITHUB_API_BASE}/repos/${repo}/actions/runs/${runId}/jobs`;
  const res = await fetch(url, { headers: buildHeaders(token) });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`GitHub jobs error (${res.status}): ${text.slice(0, 200)}`);
  }
  const data = (await res.json()) as {
    jobs?: Array<{
      id: number;
      name?: string;
      status?: string;
      conclusion?: string | null;
      started_at?: string | null;
      completed_at?: string | null;
      html_url?: string | null;
      steps?: Array<{
        name?: string;
        status?: string;
        conclusion?: string | null;
        number?: number;
        started_at?: string | null;
        completed_at?: string | null;
      }>;
    }>;
  };

  return (data.jobs || []).map((j) => ({
    id: j.id,
    name: j.name || 'job',
    status: j.status || 'unknown',
    conclusion: j.conclusion ?? null,
    started_at: j.started_at ?? null,
    completed_at: j.completed_at ?? null,
    html_url: j.html_url ?? null,
    steps: (j.steps || []).map((s) => ({
      name: s.name || 'step',
      status: s.status || 'unknown',
      conclusion: s.conclusion ?? null,
      number: s.number ?? 0,
      started_at: s.started_at ?? null,
      completed_at: s.completed_at ?? null,
    })),
  }));
}

export async function dispatchGithubWorkflow(
  token: string,
  repo: string,
  workflowFile: string,
  ref: string,
  inputs: Record<string, string>
): Promise<void> {
  const url = `${GITHUB_API_BASE}/repos/${repo}/actions/workflows/${encodeURIComponent(
    workflowFile
  )}/dispatches`;
  const res = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(token, true),
    body: JSON.stringify({ ref, inputs }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`GitHub dispatch error (${res.status}): ${text.slice(0, 300)}`);
  }
}

export function classifySnapshotTier(key: string): BackupSnapshotItem['tier'] {
  if (key.startsWith('db/daily/')) return 'daily';
  if (key.startsWith('db/monthly/')) return 'monthly';
  if (key.startsWith('db/pre-restore/')) return 'pre-restore';
  return 'other';
}

export async function listDbBackupSnapshots(
  bucket?: R2Bucket
): Promise<BackupSnapshotItem[]> {
  if (!bucket) return [];

  const items: BackupSnapshotItem[] = [];
  let cursor: string | undefined;
  let pages = 0;

  do {
    const listed = await bucket.list({
      prefix: 'db/',
      limit: 500,
      cursor,
    });
    for (const obj of listed.objects) {
      if (!obj.key.endsWith('.sql.gz')) continue;
      const parts = obj.key.split('/');
      items.push({
        key: obj.key,
        tier: classifySnapshotTier(obj.key),
        filename: parts[parts.length - 1] || obj.key,
        size: obj.size,
        uploaded: obj.uploaded.toISOString(),
      });
    }
    cursor = listed.truncated ? listed.cursor : undefined;
    pages++;
  } while (cursor && pages < 5);

  items.sort((a, b) => Date.parse(b.uploaded) - Date.parse(a.uploaded));
  return items;
}
