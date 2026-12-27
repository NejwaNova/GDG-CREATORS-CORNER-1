import type { Story, StoryNavRef, VisitorSuggestion } from './types';

export interface LocalArchive {
  savedAt: string;
  stories: Story[];
  suggestions: VisitorSuggestion[];
  removedSuggestionIds: string[];
}

const DB_NAME = 'gdg-creators-corner';
const STORE = 'kv';
const ARCHIVE_KEY = 'archive-v1';
const FALLBACK_KEY = 'gdg-cc-archive-v1';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open local archive.'));
  });
}

function isStory(value: unknown): value is Story {
  if (!value || typeof value !== 'object') return false;
  const story = value as Story;
  return typeof story.id === 'string' && typeof story.guestName === 'string' && typeof story.slug === 'string';
}

function isSuggestion(value: unknown): value is VisitorSuggestion {
  if (!value || typeof value !== 'object') return false;
  const item = value as VisitorSuggestion;
  return typeof item.id === 'string' && (item.type === 'creator' || item.type === 'question');
}

function parseArchive(value: unknown): LocalArchive | null {
  if (!value || typeof value !== 'object') return null;
  const archive = value as LocalArchive;
  if (typeof archive.savedAt !== 'string' || !archive.savedAt) return null;
  if (!Array.isArray(archive.stories) || !archive.stories.every(isStory)) return null;
  if (!Array.isArray(archive.suggestions) || !archive.suggestions.every(isSuggestion)) return null;
  const removedSuggestionIds = Array.isArray(archive.removedSuggestionIds)
    ? archive.removedSuggestionIds.filter((id): id is string => typeof id === 'string')
    : [];
  return { ...archive, removedSuggestionIds };
}

async function readFromIndexedDb(): Promise<LocalArchive | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).get(ARCHIVE_KEY);
    request.onsuccess = () => resolve(parseArchive(request.result));
    request.onerror = () => reject(request.error || new Error('Could not read local archive.'));
  });
}

async function writeToIndexedDb(archive: LocalArchive): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(archive, ARCHIVE_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Could not write local archive.'));
  });
}

function readFromLocalStorage(): LocalArchive | null {
  try {
    const raw = localStorage.getItem(FALLBACK_KEY);
    if (!raw) return null;
    return parseArchive(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writeToLocalStorage(archive: LocalArchive): void {
  localStorage.setItem(FALLBACK_KEY, JSON.stringify(archive));
}

export async function readArchive(): Promise<LocalArchive | null> {
  try {
    const stored = await readFromIndexedDb();
    if (stored) return stored;
  } catch {
    // Fall through to localStorage when IndexedDB is blocked.
  }
  return readFromLocalStorage();
}

export async function writeArchive(archive: LocalArchive): Promise<void> {
  try {
    await writeToIndexedDb(archive);
    return;
  } catch {
    writeToLocalStorage(archive);
  }
}

export function newestStamp(stories: Story[], suggestions: VisitorSuggestion[]): string {
  let latest = '';
  for (const story of stories) {
    const stamp = story.updatedAt || story.createdAt || '';
    if (stamp > latest) latest = stamp;
  }
  for (const item of suggestions) {
    const stamp = item.updatedAt || item.createdAt || '';
    if (stamp > latest) latest = stamp;
  }
  return latest;
}

export function filterPublishedStories(
  stories: Story[],
  params?: { theme?: string; q?: string }
): Story[] {
  let list = stories.filter((story) => story.status === 'published');
  if (params?.theme && params.theme !== 'all') {
    list = list.filter((story) => story.theme === params.theme);
  }
  const query = params?.q?.trim().toLowerCase();
  if (query) {
    list = list.filter(
      (story) =>
        story.guestName.toLowerCase().includes(query) ||
        story.guestRole.toLowerCase().includes(query) ||
        story.topic.toLowerCase().includes(query) ||
        story.excerpt.toLowerCase().includes(query) ||
        story.telegramHandle.toLowerCase().includes(query)
    );
  }
  list.sort(
    (a, b) => b.weekNumber - a.weekNumber || b.publishedAt.localeCompare(a.publishedAt)
  );
  return list;
}

export function storyFromArchive(
  archive: LocalArchive,
  slug: string
): { story: Story; prevStory: StoryNavRef | null; nextStory: StoryNavRef | null } | null {
  const published = [...archive.stories]
    .filter((story) => story.status === 'published')
    .sort((a, b) => a.weekNumber - b.weekNumber || a.publishedAt.localeCompare(b.publishedAt));
  const story = published.find((item) => item.slug === slug);
  if (!story) return null;
  const index = published.findIndex((item) => item.id === story.id);
  const prev = index > 0 ? published[index - 1] : null;
  const next = index >= 0 && index < published.length - 1 ? published[index + 1] : null;
  return {
    story,
    prevStory: prev
      ? { slug: prev.slug, guestName: prev.guestName, weekNumber: prev.weekNumber }
      : null,
    nextStory: next
      ? { slug: next.slug, guestName: next.guestName, weekNumber: next.weekNumber }
      : null,
  };
}
