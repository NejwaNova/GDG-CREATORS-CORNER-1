import { publishLocalDataToGit } from '../server/gitPublish.js';

try {
  const result = await publishLocalDataToGit();
  console.log(result.message);
} catch (err) {
  console.error('Publish failed:', err?.message || err);
  process.exit(1);
}
