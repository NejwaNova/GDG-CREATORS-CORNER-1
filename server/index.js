import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import {
  clearSessionCookie,
  createSessionToken,
  isAuthenticated,
  requireAdmin,
  setSessionCookie,
  verifyPassword,
} from './auth.js';
import {
  createStoryRecord,
  createSuggestionRecord,
  deleteImageIfUnused,
  deleteStoryRecord,
  deleteSuggestionRecord,
  getStorageInfo,
  getUploadsDir,
  getVerifiedStorageInfo,
  initStorage,
  listStories,
  listSuggestions,
  replaceArchiveRecords,
  sanitizeStoryInput,
  sanitizeStoryRecord,
  sanitizeSuggestionInput,
  sanitizeSuggestionRecord,
  updateStoryRecord,
  updateSuggestionStatusRecord,
} from './store.js';
import {
  getUploadFromMongo,
  isMongoEnabled,
  saveUploadToMongo,
} from './mongo.js';
import { getGitPublishStatus, publishLocalDataToGit } from './gitPublish.js';
import { THEMES } from './seed.js';

try {
  if (fs.existsSync(path.join(process.cwd(), '.env'))) {
    process.loadEnvFile(path.join(process.cwd(), '.env'));
  }
} catch {
  // .env optional if environment variables are injected externally
}

const USE_MONGO = isMongoEnabled();

const app = express();
const PORT = Number(process.env.PORT || 3001);

app.use(express.json({ limit: '15mb' }));

// Serve uploaded guest profile images (MongoDB first when enabled, then local disk)
app.get('/uploads/:filename', async (req, res, next) => {
  if (USE_MONGO) {
    try {
      const file = await getUploadFromMongo(req.params.filename);
      if (file) {
        res.setHeader('Content-Type', file.contentType);
        res.setHeader('Cache-Control', 'public, max-age=604800');
        return res.send(file.buffer);
      }
    } catch (err) {
      return next(err);
    }
  }

  const safeName = path.basename(req.params.filename || '');
  const filePath = path.join(getUploadsDir(), safeName);
  if (!safeName || !fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Not found.' });
  }
  res.setHeader('Cache-Control', 'public, max-age=604800');
  return res.sendFile(filePath);
});

// Multer config for guest profile image uploads
const ALLOWED_MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const diskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, getUploadsDir());
  },
  filename: (_req, file, cb) => {
    const ext = ALLOWED_MIME_EXT[file.mimetype] || '.jpg';
    const unique = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
    cb(null, unique);
  },
});

const upload = multer({
  storage: USE_MONGO ? multer.memoryStorage() : diskStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME_EXT[file.mimetype]) {
      return cb(new Error('Only JPG, PNG, WebP, or GIF images are allowed.'));
    }
    cb(null, true);
  },
});

// --- Health & Auth routes ---
app.get('/api/health', async (req, res) => {
  const verify = req.query.verify === '1';
  const info = verify ? await getVerifiedStorageInfo() : getStorageInfo();
  const gitStatus =
    info.storage === 'local-json' ? await getGitPublishStatus() : null;
  res.json({
    ok: true,
    ...info,
    canPublishGit: Boolean(gitStatus?.gitAvailable),
    hasUnpublishedStoryChanges: Boolean(
      gitStatus && (gitStatus.hasStoryChanges || gitStatus.aheadCount > 0)
    ),
  });
});

app.post('/api/admin/publish-git', requireAdmin, async (_req, res) => {
  const info = getStorageInfo();
  if (info.storage !== 'local-json') {
    return res.status(400).json({
      error:
        'Direct git push is only available when running locally on your computer.',
    });
  }
  try {
    const result = await publishLocalDataToGit();
    res.json(result);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Git publish failed.',
    });
  }
});

app.get('/api/auth/me', (req, res) => {
  res.json({ authenticated: isAuthenticated(req) });
});

app.post('/api/auth/login', (req, res) => {
  const { password } = req.body || {};
  if (!verifyPassword(password)) {
    return res.status(401).json({ error: 'Invalid admin password.' });
  }
  const token = createSessionToken();
  setSessionCookie(res, token, req);
  res.json({ authenticated: true });
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ authenticated: false });
});

// --- Public read-only routes ---
app.get('/api/themes', (_req, res) => {
  res.json({ themes: THEMES });
});

function latestContentStamp(items) {
  let latest = '';
  for (const item of items) {
    const stamp = String(item?.updatedAt || item?.createdAt || '');
    if (stamp > latest) latest = stamp;
  }
  return latest;
}

app.get('/api/stories', async (req, res) => {
  const { theme, q } = req.query;
  const allStories = await listStories();
  const latestUpdate = latestContentStamp(allStories);
  let stories = allStories.filter((s) => s.status === 'published');

  if (theme && theme !== 'all') {
    stories = stories.filter((s) => s.theme === theme);
  }

  if (q && typeof q === 'string' && q.trim()) {
    const needle = q.trim().toLowerCase();
    stories = stories.filter(
      (s) =>
        s.guestName.toLowerCase().includes(needle) ||
        s.guestRole.toLowerCase().includes(needle) ||
        s.topic.toLowerCase().includes(needle) ||
        s.excerpt.toLowerCase().includes(needle) ||
        s.telegramHandle.toLowerCase().includes(needle)
    );
  }

  stories.sort((a, b) => b.weekNumber - a.weekNumber || b.publishedAt.localeCompare(a.publishedAt));
  res.json({ stories, latestUpdate });
});

app.get('/api/stories/:slug', async (req, res) => {
  const stories = await listStories();
  const authed = isAuthenticated(req);
  const story = stories.find(
    (s) => s.slug === req.params.slug && (s.status === 'published' || authed)
  );
  if (!story) {
    return res.status(404).json({
      error: 'Story not found.',
      latestUpdate: latestContentStamp(stories),
    });
  }

  const published = stories
    .filter((s) => s.status === 'published')
    .sort((a, b) => a.weekNumber - b.weekNumber);
  const idx = published.findIndex((s) => s.id === story.id);
  const prevStory = idx > 0 ? { slug: published[idx - 1].slug, guestName: published[idx - 1].guestName, weekNumber: published[idx - 1].weekNumber } : null;
  const nextStory = idx !== -1 && idx < published.length - 1 ? { slug: published[idx + 1].slug, guestName: published[idx + 1].guestName, weekNumber: published[idx + 1].weekNumber } : null;

  res.json({
    story,
    prevStory,
    nextStory,
    latestUpdate: latestContentStamp(stories),
  });
});

// Public visitor suggestions (recommend a creator / suggest questions)
app.post('/api/suggestions', async (req, res) => {
  const result = sanitizeSuggestionInput(req.body);
  if (result.error) {
    return res.status(400).json({ error: result.error });
  }
  const created = await createSuggestionRecord({
    id: `sug-${crypto.randomUUID()}`,
    ...result.data,
    createdAt: new Date().toISOString(),
  });
  res.status(201).json({ submitted: true, id: created.id });
});

// --- Admin-only routes ---
app.get('/api/admin/suggestions', requireAdmin, async (_req, res) => {
  const suggestions = (await listSuggestions()).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  );
  res.json({ suggestions });
});

app.patch('/api/admin/suggestions/:id', requireAdmin, async (req, res) => {
  const nextStatus = req.body?.status === 'reviewed' ? 'reviewed' : 'new';
  const updated = await updateSuggestionStatusRecord(req.params.id, nextStatus);
  if (!updated) {
    return res.status(404).json({ error: 'Suggestion not found.' });
  }
  res.json({ suggestion: updated });
});

app.delete('/api/admin/suggestions/:id', requireAdmin, async (req, res) => {
  const deleted = await deleteSuggestionRecord(req.params.id);
  if (!deleted) {
    return res.status(404).json({ error: 'Suggestion not found.' });
  }
  res.json({ deleted: true });
});

app.put('/api/admin/archive', requireAdmin, async (req, res) => {
  const rawStories = Array.isArray(req.body?.stories) ? req.body.stories : null;
  const rawSuggestions = Array.isArray(req.body?.suggestions) ? req.body.suggestions : null;
  const removedSuggestionIds = Array.isArray(req.body?.removedSuggestionIds)
    ? req.body.removedSuggestionIds.map((id) => String(id)).slice(0, 500)
    : [];
  if (!rawStories || !rawSuggestions) {
    return res.status(400).json({ error: 'Stories and suggestions are required.' });
  }
  if (rawStories.length > 200 || rawSuggestions.length > 500) {
    return res.status(400).json({ error: 'Archive is too large to restore.' });
  }

  const stories = [];
  for (const raw of rawStories) {
    const result = sanitizeStoryRecord(raw, stories);
    if (result.error) {
      return res.status(400).json({ error: result.error });
    }
    stories.push(result.data);
  }

  const suggestions = [];
  for (const raw of rawSuggestions) {
    const result = sanitizeSuggestionRecord(raw);
    if (result.error) {
      return res.status(400).json({ error: result.error });
    }
    suggestions.push(result.data);
  }

  await replaceArchiveRecords(stories, suggestions, removedSuggestionIds);
  res.json({
    restored: true,
    stories,
    suggestions,
    latestUpdate: latestContentStamp([...stories, ...suggestions]),
  });
});

app.get('/api/admin/stories', requireAdmin, async (_req, res) => {
  const stories = (await listStories()).sort(
    (a, b) => b.weekNumber - a.weekNumber || b.updatedAt.localeCompare(a.updatedAt)
  );
  res.json({ stories });
});

app.post('/api/upload', requireAdmin, (req, res) => {
  upload.single('image')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ error: err.message || 'Image upload failed.' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided.' });
    }

    if (USE_MONGO) {
      try {
        const ext = ALLOWED_MIME_EXT[req.file.mimetype] || '.jpg';
        const url = await saveUploadToMongo(
          req.file.buffer,
          req.file.mimetype,
          ext
        );
        return res.status(201).json({ url });
      } catch (uploadErr) {
        console.error(uploadErr);
        return res.status(500).json({
          error: uploadErr instanceof Error ? uploadErr.message : 'Image upload failed.',
        });
      }
    }

    res.status(201).json({ url: `/uploads/${req.file.filename}` });
  });
});

app.post('/api/stories', requireAdmin, async (req, res) => {
  const stories = await listStories();
  const result = sanitizeStoryInput(req.body, stories);
  if (result.error) {
    return res.status(400).json({ error: result.error });
  }
  const now = new Date().toISOString();
  const created = await createStoryRecord({
    id: `story-${crypto.randomUUID()}`,
    ...result.data,
    createdAt: now,
    updatedAt: now,
  });
  res.status(201).json({ story: created });
});

app.put('/api/stories/:id', requireAdmin, async (req, res) => {
  const stories = await listStories();
  const index = stories.findIndex((s) => s.id === req.params.id);
  if (index === -1) {
    return res.status(404).json({ error: 'Story not found.' });
  }
  const existing = stories[index];
  const result = sanitizeStoryInput(req.body, stories, existing.id);
  if (result.error) {
    return res.status(400).json({ error: result.error });
  }

  const nextStory = {
    ...existing,
    ...result.data,
    updatedAt: new Date().toISOString(),
  };
  const updated = await updateStoryRecord(existing.id, nextStory);
  if (!updated) {
    return res.status(404).json({ error: 'Story not found.' });
  }

  if (existing.profileImage && existing.profileImage !== updated.profileImage) {
    const remainingStories = stories.map((s) => (s.id === updated.id ? updated : s));
    await deleteImageIfUnused(existing.profileImage, remainingStories);
  }

  res.json({ story: updated });
});

app.delete('/api/stories/:id', requireAdmin, async (req, res) => {
  const result = await deleteStoryRecord(req.params.id);
  if (!result) {
    return res.status(404).json({ error: 'Story not found.' });
  }
  await deleteImageIfUnused(result.target.profileImage, result.remaining);
  res.json({ deleted: true });
});

// Serve built frontend (dist/ may appear after the watcher starts)
const distDir = path.join(process.cwd(), 'dist');
app.use(express.static(distDir));
app.get('/{*splat}', (req, res, next) => {
  if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/')) {
    return next();
  }
  const indexPath = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexPath)) {
    return res
      .status(503)
      .type('html')
      .send('Frontend is not built yet. Run npm run build, or wait for npm run dev.');
  }
  res.sendFile(indexPath);
});

app.use((err, _req, res, _next) => {
  if (err && err.status === 404) {
    return res.status(404).json({ error: 'Not found.' });
  }
  console.error('Server error:', err);
  const status = Number(err?.statusCode || err?.status || 500);
  const message =
    err?.expose && err?.message ? err.message : 'Internal server error.';
  res.status(status).json({ error: message });
});

async function start() {
  await initStorage();
  const info = getStorageInfo();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`GDG AASTU Creator's Corner server listening on http://localhost:${PORT} [${info.label}]`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err?.message || err);
  process.exit(1);
});
