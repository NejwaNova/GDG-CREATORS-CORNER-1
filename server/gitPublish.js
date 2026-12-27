import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function runGit(args) {
  const { stdout, stderr } = await execFileAsync('git', args, {
    cwd: process.cwd(),
    windowsHide: true,
  });
  return {
    stdout: String(stdout || '').trim(),
    stderr: String(stderr || '').trim(),
  };
}

export async function getGitPublishStatus() {
  try {
    const { stdout: statusOut } = await runGit([
      'status',
      '--porcelain',
      '--',
      'data/stories.json',
    ]);
    const hasStoryChanges = Boolean(statusOut);

    let aheadCount = 0;
    try {
      const { stdout: aheadOut } = await runGit([
        'rev-list',
        '--count',
        '@{u}..HEAD',
      ]);
      aheadCount = Number.parseInt(aheadOut || '0', 10) || 0;
    } catch {
      aheadCount = 0;
    }

    return {
      gitAvailable: true,
      hasStoryChanges,
      aheadCount,
    };
  } catch {
    return {
      gitAvailable: false,
      hasStoryChanges: false,
      aheadCount: 0,
    };
  }
}

export async function publishLocalDataToGit() {
  const status = await getGitPublishStatus();
  if (!status.gitAvailable) {
    throw new Error('Git is not available in this folder.');
  }

  let committed = false;
  if (status.hasStoryChanges) {
    await runGit(['add', '--', 'data/stories.json']);
    await runGit([
      'commit',
      '-m',
      `Update Creator's Corner stories (${new Date().toISOString().slice(0, 10)})`,
      '--',
      'data/stories.json',
    ]);
    committed = true;
  }

  if (!committed && status.aheadCount === 0) {
    return {
      committed: false,
      pushed: false,
      message: 'Your local stories.json is already published and up to date on GitHub.',
    };
  }

  await runGit(['push']);
  return {
    committed,
    pushed: true,
    message: 'Published local data/stories.json to GitHub. Render will update for all visitors shortly.',
  };
}
