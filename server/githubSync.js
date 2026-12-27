import fs from 'node:fs';
import path from 'node:path';

let writeQueue = Promise.resolve();

function cleanEnvValue(raw) {
  return String(raw || '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim();
}

export function normalizeGitHubRepo(raw) {
  let value = cleanEnvValue(raw);
  if (!value) return '';
  value = value
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/^git@github\.com:/i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  const parts = value.split('/').filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  return value;
}

export function getGitHubConfig() {
  let token = cleanEnvValue(process.env.GITHUB_TOKEN);
  if (/^bearer\s+/i.test(token)) {
    token = token.replace(/^bearer\s+/i, '').trim();
  }
  const repo = normalizeGitHubRepo(process.env.GITHUB_REPO);
  const branch = cleanEnvValue(process.env.GITHUB_BRANCH) || 'master';
  return { token, repo, branch };
}

export function isGitHubSyncEnabled() {
  const { token, repo } = getGitHubConfig();
  return Boolean(token && repo && /^[^/\s]+\/[^/\s]+$/.test(repo));
}

function apiHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'gdg-aastu-creators-corner',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

function createSyncError(message, statusCode = 502) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.expose = true;
  return err;
}

function extractGitHubMessage(detail) {
  if (!detail) return '';
  try {
    const parsed = JSON.parse(detail);
    if (parsed && typeof parsed.message === 'string') {
      return parsed.message.trim();
    }
  } catch {
    // Non-JSON response body
  }
  return String(detail).trim().slice(0, 180);
}

function formatGitHubFailure(status, detail, { repo, branch, repoPath }) {
  const ghMessage = extractGitHubMessage(detail);
  const lower = `${ghMessage} ${String(detail || '')}`.toLowerCase();
  if (status === 401) {
    return createSyncError(
      'GitHub sync failed (401): Your GITHUB_TOKEN is invalid or expired.',
      502
    );
  }
  if (status === 403 || status === 404) {
    if (lower.includes('resource not accessible') || lower.includes('permission')) {
      return createSyncError(
        `GitHub sync failed (${status}): ${ghMessage || 'Resource not accessible'} for ${repo}. Make sure "${repo}" is included under Repository access with Contents: Read & Write (or use a Classic PAT with the "repo" scope).`,
        502
      );
    }
    return createSyncError(
      `GitHub sync failed (${status}): ${ghMessage || `Could not access ${repo} on branch "${branch}" (${repoPath})`}. Check GITHUB_REPO, GITHUB_BRANCH, and token permissions.`,
      502
    );
  }
  if (status === 422) {
    return createSyncError(
      `GitHub sync failed (422): Branch "${branch}" or file "${repoPath}" conflict (${detail.slice(0, 140)}).`,
      502
    );
  }
  return createSyncError(
    `GitHub sync failed (${status}): ${detail.slice(0, 180) || 'Unknown GitHub API error.'}`,
    502
  );
}

async function getRemoteFileSha(token, repo, branch, repoPath) {
  const dir = path.posix.dirname(repoPath);
  const fileName = path.posix.basename(repoPath);
  const dirPath = dir === '.' ? '' : dir;
  const listUrl = `https://api.github.com/repos/${repo}/contents/${dirPath}?ref=${encodeURIComponent(branch)}`;

  const res = await fetch(listUrl, {
    headers: apiHeaders(token),
    cache: 'no-store',
  });

  if (res.status === 404) {
    // Directory may not exist yet on a new repo; fall back to checking the repo + branch
    const branchRes = await fetch(
      `https://api.github.com/repos/${repo}/branches/${encodeURIComponent(branch)}`,
      { headers: apiHeaders(token), cache: 'no-store' }
    );
    if (!branchRes.ok) {
      const detail = await branchRes.text().catch(() => '');
      throw formatGitHubFailure(branchRes.status, detail, { repo, branch, repoPath });
    }
    return undefined;
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw formatGitHubFailure(res.status, detail, { repo, branch, repoPath });
  }

  const entries = await res.json();
  if (!Array.isArray(entries)) return undefined;
  const match = entries.find((item) => item?.name === fileName);
  return match?.sha;
}

export async function pullJsonFromGitHub(repoPath) {
  const { token, repo, branch } = getGitHubConfig();
  if (!token || !repo) return null;

  const url = `https://api.github.com/repos/${repo}/contents/${repoPath}?ref=${encodeURIComponent(branch)}`;
  const res = await fetch(url, {
    headers: {
      ...apiHeaders(token),
      Accept: 'application/vnd.github.raw+json',
    },
    cache: 'no-store',
  });
  if (!res.ok) return null;

  return res.json();
}

async function pushFileToGitHubOnce(repoPath, contentString, message) {
  const { token, repo, branch } = getGitHubConfig();
  if (!token || !repo) return;

  const sha = await getRemoteFileSha(token, repo, branch, repoPath);
  const url = `https://api.github.com/repos/${repo}/contents/${repoPath}`;
  const body = {
    message,
    content: Buffer.from(contentString, 'utf8').toString('base64'),
    branch,
    ...(sha ? { sha } : {}),
  };

  const putRes = await fetch(url, {
    method: 'PUT',
    headers: {
      ...apiHeaders(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    cache: 'no-store',
  });

  if (!putRes.ok) {
    const detail = await putRes.text().catch(() => '');
    const err = formatGitHubFailure(putRes.status, detail, { repo, branch, repoPath });
    err.httpStatus = putRes.status;
    throw err;
  }
}

async function pushFileToGitHub(repoPath, contentString, message) {
  try {
    await pushFileToGitHubOnce(repoPath, contentString, message);
  } catch (err) {
    if (err?.httpStatus === 409 || err?.httpStatus === 422) {
      await pushFileToGitHubOnce(repoPath, contentString, message);
      return;
    }
    throw err;
  }
}

export function queueGitHubSync(repoPath, data, message) {
  if (!isGitHubSyncEnabled()) return Promise.resolve();

  const serialized = JSON.stringify(data, null, 2);
  const run = writeQueue
    .catch(() => {})
    .then(() => pushFileToGitHub(repoPath, serialized, message));

  writeQueue = run.catch(() => {});
  return run;
}

export async function syncLocalFileFromGitHub(localFilePath, repoPath) {
  if (!isGitHubSyncEnabled()) return false;
  try {
    const remote = await pullJsonFromGitHub(repoPath);
    if (!Array.isArray(remote)) return false;
    fs.mkdirSync(path.dirname(localFilePath), { recursive: true });
    fs.writeFileSync(localFilePath, JSON.stringify(remote, null, 2), 'utf8');
    return true;
  } catch (err) {
    console.warn(`GitHub pull skipped for ${repoPath}:`, err?.message || err);
    return false;
  }
}

export async function checkGitHubConnection() {
  if (!isGitHubSyncEnabled()) return null;
  const { token, repo, branch } = getGitHubConfig();
  try {
    const [repoRes, branchRes] = await Promise.all([
      fetch(`https://api.github.com/repos/${repo}`, {
        headers: apiHeaders(token),
        cache: 'no-store',
      }),
      fetch(
        `https://api.github.com/repos/${repo}/branches/${encodeURIComponent(branch)}`,
        { headers: apiHeaders(token), cache: 'no-store' }
      ),
    ]);

    if (!repoRes.ok) {
      const detail = await repoRes.text().catch(() => '');
      const err = formatGitHubFailure(repoRes.status, detail, {
        repo,
        branch,
        repoPath: 'data/stories.json',
      });
      return { ok: false, error: err.message };
    }

    const repoData = await repoRes.json().catch(() => null);
    if (repoData?.permissions && repoData.permissions.push === false) {
      return {
        ok: false,
        error: `GitHub sync failed (403): Token only has read access to ${repo}. Grant Contents: Read & Write (or use a Classic PAT with the "repo" scope).`,
      };
    }

    if (!branchRes.ok) {
      const detail = await branchRes.text().catch(() => '');
      const err = formatGitHubFailure(branchRes.status, detail, {
        repo,
        branch,
        repoPath: 'data/stories.json',
      });
      return { ok: false, error: err.message };
    }
    return { ok: true, repo, branch };
  } catch (err) {
    return {
      ok: false,
      error: `Could not reach GitHub API: ${err?.message || 'Network error'}`,
    };
  }
}
