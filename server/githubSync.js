import fs from 'node:fs';
import path from 'node:path';

let writeQueue = Promise.resolve();

export function getGitHubConfig() {
  const token = String(process.env.GITHUB_TOKEN || '').trim();
  const repo = String(process.env.GITHUB_REPO || '').trim();
  const branch = String(process.env.GITHUB_BRANCH || 'master').trim() || 'master';
  return { token, repo, branch };
}

export function isGitHubSyncEnabled() {
  const { token, repo } = getGitHubConfig();
  return Boolean(token && repo && repo.includes('/'));
}

function apiHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'gdg-aastu-creators-corner',
    'X-GitHub-Api-Version': '2022-11-28',
  };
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
  });
  if (!res.ok) return null;

  return res.json();
}

async function pushFileToGitHub(repoPath, contentString, message) {
  const { token, repo, branch } = getGitHubConfig();
  if (!token || !repo) return;

  const url = `https://api.github.com/repos/${repo}/contents/${repoPath}`;
  let sha;

  const existingRes = await fetch(`${url}?ref=${encodeURIComponent(branch)}`, {
    headers: apiHeaders(token),
  });
  if (existingRes.ok) {
    const existing = await existingRes.json();
    sha = existing?.sha;
  }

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
  });

  if (!putRes.ok) {
    const text = await putRes.text().catch(() => '');
    throw new Error(`GitHub sync failed (${putRes.status}): ${text.slice(0, 200)}`);
  }
}

export function queueGitHubSync(repoPath, data, message) {
  if (!isGitHubSyncEnabled()) return Promise.resolve();

  const serialized = JSON.stringify(data, null, 2);
  writeQueue = writeQueue
    .catch(() => {})
    .then(() => pushFileToGitHub(repoPath, serialized, message));

  return writeQueue;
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
