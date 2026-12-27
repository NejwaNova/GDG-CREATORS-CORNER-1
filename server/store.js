import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { SEED_STORIES, THEMES } from './seed.js';
import {
  deleteUploadFromMongo,
  ensureMongoSeeded,
  getDb,
  isMongoEnabled,
  stripMongoId,
} from './mongo.js';
import {
  checkGitHubConnection,
  getGitHubConfig,
  isGitHubSyncEnabled,
  queueGitHubSync,
  syncLocalFileFromGitHub,
} from './githubSync.js';

function getDataDir() {
  const custom = String(process.env.DATA_DIR || '').trim();
  return custom ? path.resolve(custom) : path.join(process.cwd(), 'data');
}

function getStoriesFile() {
  return path.join(getDataDir(), 'stories.json');
}

function getSuggestionsFile() {
  return path.join(getDataDir(), 'suggestions.json');
}

export function getUploadsDir() {
  const uploadsDir = path.join(getDataDir(), 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  return uploadsDir;
}

export function ensureStorage() {
  const dataDir = getDataDir();
  const uploadsDir = path.join(dataDir, 'uploads');
  const storiesFile = getStoriesFile();
  const suggestionsFile = getSuggestionsFile();

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });

  if (!fs.existsSync(storiesFile)) {
    atomicWriteJson(storiesFile, SEED_STORIES);
  }
  if (!fs.existsSync(suggestionsFile)) {
    atomicWriteJson(suggestionsFile, []);
  }
}

export function getStorageInfo() {
  if (isMongoEnabled()) {
    return {
      storage: 'mongodb',
      persistent: true,
      label: 'MongoDB (persistent)',
    };
  }
  if (String(process.env.DATA_DIR || '').trim()) {
    return {
      storage: 'disk',
      persistent: true,
      label: 'Persistent disk JSON',
    };
  }
  if (isGitHubSyncEnabled()) {
    const { repo, branch } = getGitHubConfig();
    return {
      storage: 'github-json',
      persistent: true,
      label: `GitHub-synced JSON (${repo}@${branch})`,
    };
  }
  const hasPartialGitHub =
    Boolean(String(process.env.GITHUB_TOKEN || '').trim()) ||
    Boolean(String(process.env.GITHUB_REPO || '').trim());
  const isHostedEphemeral =
    Boolean(process.env.RENDER) ||
    Boolean(process.env.RENDER_SERVICE_ID) ||
    Boolean(process.env.RAILWAY_ENVIRONMENT) ||
    Boolean(process.env.FLY_APP_NAME) ||
    process.env.NODE_ENV === 'production';
  if (isHostedEphemeral) {
    return {
      storage: 'ephemeral-json',
      persistent: false,
      label: 'Temporary container JSON (resets on sleep/restart)',
      ...(hasPartialGitHub
        ? {
            syncError:
              'GitHub sync is partially configured. Both GITHUB_TOKEN and GITHUB_REPO (owner/repo) must be set in Render Environment.',
          }
        : {}),
    };
  }
  return {
    storage: 'local-json',
    persistent: true,
    label: 'Local JSON files (data/stories.json)',
  };
}

export async function getVerifiedStorageInfo() {
  const info = getStorageInfo();
  if (info.storage === 'github-json') {
    const gh = await checkGitHubConnection();
    if (gh && !gh.ok) {
      return {
        ...info,
        persistent: false,
        syncError: gh.error,
      };
    }
  }
  return info;
}

export async function initStorage() {
  if (isMongoEnabled()) {
    const localStories = readBundledSeedStories();
    const localSuggestions = readBundledSuggestions();
    await ensureMongoSeeded(localStories, localSuggestions);
    return 'mongodb';
  }

  ensureStorage();
  if (isGitHubSyncEnabled()) {
    await syncLocalFileFromGitHub(getStoriesFile(), 'data/stories.json');
    await syncLocalFileFromGitHub(getSuggestionsFile(), 'data/suggestions.json');
    return 'github-json';
  }
  return getStorageInfo().storage;
}

function atomicWriteJson(filePath, data) {
  const tempPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tempPath, filePath);
}

function normalizeStoryTheme(story) {
  const weekNumber = Number(story.weekNumber);
  if (!Number.isInteger(weekNumber) || weekNumber < 1) {
    return { story, changed: false };
  }

  const weekCycle = ((weekNumber - 1) % THEMES.length) + 1;
  const theme = THEMES.find((entry) => entry.weekCycle === weekCycle);
  if (!theme || story.theme === theme.id) {
    return { story, changed: false };
  }

  return { story: { ...story, theme: theme.id }, changed: true };
}

function readBundledSeedStories() {
  const filePath = getStoriesFile();
  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((raw) => normalizeStoryTheme(raw).story);
      }
    } catch {
      // Fallback to built-in seed stories
    }
  }
  return SEED_STORIES.map((raw) => normalizeStoryTheme(raw).story);
}

function readBundledSuggestions() {
  const filePath = getSuggestionsFile();
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function readStories() {
  ensureStorage();
  const storiesFile = getStoriesFile();
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(storiesFile, 'utf8'));
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) return [];

  let changed = false;
  const stories = parsed.map((raw) => {
    const result = normalizeStoryTheme(raw);
    if (result.changed) changed = true;
    return result.story;
  });

  if (changed) atomicWriteJson(storiesFile, stories);
  return stories;
}

export function writeStories(stories) {
  ensureStorage();
  atomicWriteJson(getStoriesFile(), stories);
}

export async function listStories() {
  if (!isMongoEnabled()) {
    return readStories();
  }

  const db = await getDb();
  const docs = await db
    .collection('stories')
    .find({})
    .sort({ weekNumber: -1, updatedAt: -1 })
    .toArray();

  return docs.map((doc) => normalizeStoryTheme(stripMongoId(doc)).story);
}

export async function createStoryRecord(story) {
  if (!isMongoEnabled()) {
    const stories = readStories();
    stories.push(story);
    await queueGitHubSync(
      'data/stories.json',
      stories,
      `Add story: ${story.guestName} (Week ${story.weekNumber})`
    );
    writeStories(stories);
    return story;
  }

  const db = await getDb();
  await db.collection('stories').insertOne({ _id: story.id, ...story });
  return story;
}

export async function updateStoryRecord(id, story) {
  if (!isMongoEnabled()) {
    const stories = readStories();
    const index = stories.findIndex((s) => s.id === id);
    if (index === -1) return null;
    stories[index] = story;
    await queueGitHubSync(
      'data/stories.json',
      stories,
      `Update story: ${story.guestName} (${story.status})`
    );
    writeStories(stories);
    return story;
  }

  const db = await getDb();
  const result = await db
    .collection('stories')
    .replaceOne({ _id: id }, { _id: id, ...story });

  if (result.matchedCount === 0) return null;
  return story;
}

export async function deleteStoryRecord(id) {
  if (!isMongoEnabled()) {
    const stories = readStories();
    const target = stories.find((s) => s.id === id);
    if (!target) return null;
    const remaining = stories.filter((s) => s.id !== id);
    await queueGitHubSync(
      'data/stories.json',
      remaining,
      `Delete story: ${target.guestName}`
    );
    writeStories(remaining);
    return { target, remaining };
  }

  const db = await getDb();
  const existingStories = await listStories();
  const target = existingStories.find((s) => s.id === id);
  if (!target) return null;

  await db.collection('stories').deleteOne({ _id: id });
  return {
    target,
    remaining: existingStories.filter((s) => s.id !== id),
  };
}

export function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function isValidTheme(themeId) {
  return THEMES.some((t) => t.id === themeId);
}

export function sanitizeStoryInput(body, existingStories = [], editingId = null) {
  const guestName = String(body.guestName || '').trim();
  const topic = String(body.topic || '').trim();
  const theme = String(body.theme || '').trim();

  if (!guestName) return { error: 'Guest name is required.' };
  if (!topic) return { error: 'Topic title is required.' };
  if (!isValidTheme(theme)) return { error: 'A valid weekly theme is required.' };

  const weekNumber = Number.parseInt(body.weekNumber, 10);
  if (Number.isNaN(weekNumber) || weekNumber < 1) {
    return { error: 'Week number must be a positive integer.' };
  }
  const weekCycle = ((weekNumber - 1) % THEMES.length) + 1;
  const scheduledTheme = THEMES.find((entry) => entry.weekCycle === weekCycle);
  if (!scheduledTheme) {
    return { error: `No theme is configured for week ${weekCycle}.` };
  }

  let baseSlug = slugify(body.slug || `${guestName}-${topic.split(' ').slice(0, 4).join('-')}`);
  if (!baseSlug) baseSlug = `story-${Date.now()}`;

  let uniqueSlug = baseSlug;
  let counter = 2;
  while (
    existingStories.some((s) => s.slug === uniqueSlug && s.id !== editingId)
  ) {
    uniqueSlug = `${baseSlug}-${counter}`;
    counter += 1;
  }

  const rawQa = Array.isArray(body.qa) ? body.qa : [];
  const qa = rawQa
    .map((item, idx) => ({
      id: String(item?.id || `q-${idx + 1}`),
      question: String(item?.question || '').trim(),
      answer: String(item?.answer || '').trim(),
    }))
    .filter((item) => item.question || item.answer);

  if (qa.length === 0) {
    return { error: 'At least one terminal Q&A entry is required.' };
  }

  const takeaways = Array.isArray(body.takeaways)
    ? body.takeaways.map((t) => String(t || '').trim()).filter(Boolean)
    : [];

  const socials = body.socials && typeof body.socials === 'object' ? body.socials : {};

  return {
    data: {
      slug: uniqueSlug,
      weekNumber,
      theme: scheduledTheme.id,
      topic,
      excerpt: String(body.excerpt || '').trim(),
      guestName,
      guestRole: String(body.guestRole || '').trim(),
      telegramHandle: String(body.telegramHandle || '').trim(),
      profileImage: String(body.profileImage || '').trim(),
      socials: {
        telegram: String(socials.telegram || '').trim(),
        github: String(socials.github || '').trim(),
        linkedin: String(socials.linkedin || '').trim(),
        website: String(socials.website || '').trim(),
      },
      intro: String(body.intro || '').trim(),
      qa,
      takeaways,
      publishedAt: String(body.publishedAt || new Date().toISOString().slice(0, 10)).trim(),
      status: body.status === 'draft' ? 'draft' : 'published',
    },
  };
}

export function deleteLocalUploadIfUnused(imageUrl, stories) {
  if (!imageUrl || !imageUrl.startsWith('/uploads/')) return;
  const stillUsed = stories.some((s) => s.profileImage === imageUrl);
  if (stillUsed) return;

  const filename = path.basename(imageUrl);
  const fullPath = path.join(getUploadsDir(), filename);
  if (fs.existsSync(fullPath)) {
    try {
      fs.unlinkSync(fullPath);
    } catch {
      // Non-fatal cleanup failure
    }
  }
}

export async function deleteImageIfUnused(imageUrl, stories) {
  if (!imageUrl || !imageUrl.startsWith('/uploads/')) return;
  const stillUsed = stories.some((s) => s.profileImage === imageUrl);
  if (stillUsed) return;

  if (isMongoEnabled()) {
    await deleteUploadFromMongo(imageUrl);
    return;
  }

  deleteLocalUploadIfUnused(imageUrl, stories);
}

export function readSuggestions() {
  ensureStorage();
  try {
    const raw = fs.readFileSync(getSuggestionsFile(), 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeSuggestions(suggestions) {
  ensureStorage();
  atomicWriteJson(getSuggestionsFile(), suggestions);
}

export async function listSuggestions() {
  if (!isMongoEnabled()) {
    return readSuggestions();
  }

  const db = await getDb();
  const docs = await db
    .collection('suggestions')
    .find({})
    .sort({ createdAt: -1 })
    .toArray();

  return docs.map(stripMongoId);
}

export async function createSuggestionRecord(suggestion) {
  if (!isMongoEnabled()) {
    const suggestions = readSuggestions();
    suggestions.unshift(suggestion);
    writeSuggestions(suggestions);
    await queueGitHubSync(
      'data/suggestions.json',
      suggestions,
      `Add visitor ${suggestion.type} suggestion`
    ).catch((err) => console.warn('GitHub suggestion sync skipped:', err?.message || err));
    return suggestion;
  }

  const db = await getDb();
  await db.collection('suggestions').insertOne({ _id: suggestion.id, ...suggestion });
  return suggestion;
}

export async function updateSuggestionStatusRecord(id, nextStatus) {
  if (!isMongoEnabled()) {
    const suggestions = readSuggestions();
    const idx = suggestions.findIndex((s) => s.id === id);
    if (idx === -1) return null;
    suggestions[idx] = {
      ...suggestions[idx],
      status: nextStatus,
      updatedAt: new Date().toISOString(),
    };
    writeSuggestions(suggestions);
    await queueGitHubSync(
      'data/suggestions.json',
      suggestions,
      `Update suggestion status: ${nextStatus}`
    );
    return suggestions[idx];
  }

  const db = await getDb();
  const updated = await db
    .collection('suggestions')
    .findOneAndUpdate(
      { _id: id },
      { $set: { status: nextStatus, updatedAt: new Date().toISOString() } },
      { returnDocument: 'after' }
    );

  return stripMongoId(updated);
}

export function sanitizeStoryRecord(raw, existingStories = []) {
  const id = String(raw?.id || '').trim();
  if (!/^[\w-]{4,80}$/.test(id)) {
    return { error: 'Invalid story id.' };
  }

  const result = sanitizeStoryInput(raw, existingStories, id);
  if (result.error) return result;

  const createdAt = String(raw?.createdAt || new Date().toISOString());
  const updatedAt = String(raw?.updatedAt || createdAt);
  return {
    data: {
      id,
      ...result.data,
      createdAt,
      updatedAt,
    },
  };
}

export function sanitizeSuggestionRecord(raw) {
  const id = String(raw?.id || '').trim();
  if (!/^[\w-]{4,80}$/.test(id)) {
    return { error: 'Invalid suggestion id.' };
  }

  const result = sanitizeSuggestionInput({ ...raw, status: undefined });
  if (result.error) return result;

  const createdAt = String(raw?.createdAt || new Date().toISOString());
  const updatedAt = String(raw?.updatedAt || createdAt);
  return {
    data: {
      id,
      ...result.data,
      status: raw?.status === 'reviewed' ? 'reviewed' : 'new',
      createdAt,
      updatedAt,
    },
  };
}

function mergeSuggestions(existing, incoming, removedSuggestionIds) {
  const removed = new Set(removedSuggestionIds);
  const byId = new Map(
    existing.filter((item) => item?.id && !removed.has(item.id)).map((item) => [item.id, item])
  );
  for (const item of incoming) {
    if (!removed.has(item.id)) byId.set(item.id, item);
  }
  return [...byId.values()];
}

export async function replaceArchiveRecords(stories, suggestions, removedSuggestionIds = []) {
  const removed = removedSuggestionIds.map((id) => String(id));

  if (!isMongoEnabled()) {
    const mergedSuggestions = mergeSuggestions(readSuggestions(), suggestions, removed);
    await queueGitHubSync(
      'data/stories.json',
      stories,
      `Sync archive (${stories.length} stories)`
    );
    await queueGitHubSync(
      'data/suggestions.json',
      mergedSuggestions,
      `Sync suggestions (${mergedSuggestions.length} items)`
    );
    writeStories(stories);
    writeSuggestions(mergedSuggestions);
    return;
  }

  const db = await getDb();
  const storiesCol = db.collection('stories');
  const suggestionsCol = db.collection('suggestions');

  await storiesCol.deleteMany({});
  if (stories.length > 0) {
    await storiesCol.insertMany(
      stories.map((story) => ({ _id: story.id, ...story })),
      { ordered: true }
    );
  }

  if (removed.length > 0) {
    await suggestionsCol.deleteMany({ _id: { $in: removed } });
  }

  for (const item of suggestions) {
    if (removed.includes(item.id)) continue;
    await suggestionsCol.replaceOne({ _id: item.id }, { _id: item.id, ...item }, { upsert: true });
  }
}

export async function deleteSuggestionRecord(id) {
  if (!isMongoEnabled()) {
    const suggestions = readSuggestions();
    const exists = suggestions.some((s) => s.id === id);
    if (!exists) return false;
    const next = suggestions.filter((s) => s.id !== id);
    writeSuggestions(next);
    await queueGitHubSync(
      'data/suggestions.json',
      next,
      'Delete visitor suggestion'
    );
    return true;
  }

  const db = await getDb();
  const result = await db.collection('suggestions').deleteOne({ _id: id });
  return result.deletedCount > 0;
}

export function sanitizeSuggestionInput(body) {
  const type = body?.type === 'question' ? 'question' : 'creator';
  const creatorName = String(body?.creatorName || '').trim().slice(0, 120);
  const creatorContact = String(body?.creatorContact || '').trim().slice(0, 200);
  const reason = String(body?.reason || '').trim().slice(0, 1200);
  const submittedBy = String(body?.submittedBy || '').trim().slice(0, 100);
  const rawTheme = String(body?.theme || 'any').trim();
  const theme = rawTheme === 'any' || isValidTheme(rawTheme) ? rawTheme : 'any';

  const rawQuestions = Array.isArray(body?.questions)
    ? body.questions
    : typeof body?.questionsText === 'string'
      ? body.questionsText.split('\n')
      : [];

  const questions = rawQuestions
    .map((q) => String(q || '').trim().slice(0, 400))
    .filter(Boolean)
    .slice(0, 8);

  if (type === 'creator') {
    if (!creatorName) {
      return { error: 'Please enter the creator or builder name.' };
    }
    if (!reason && !creatorContact && questions.length === 0) {
      return { error: 'Please add their Telegram/link or why you recommend them.' };
    }
  } else if (questions.length === 0) {
    return { error: 'Please write at least one question you want us to ask.' };
  }

  return {
    data: {
      type,
      creatorName,
      creatorContact,
      theme,
      reason,
      questions,
      submittedBy,
      status: 'new',
    },
  };
}
