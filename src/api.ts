import type { StorageHealth, Story, StoryNavRef, VisitorSuggestion } from './types';
import {
  filterPublishedStories,
  newestStamp,
  readArchive,
  storyFromArchive,
  writeArchive,
  type LocalArchive,
} from './localArchive';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      credentials: 'include',
      ...options,
    });
  } catch {
    throw new Error(
      'Cannot reach the API. Start the app with npm run dev (or npm start) and open http://localhost:3001'
    );
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(
      data.error ||
        `Request failed (${res.status}). The page loaded without the Node API — run npm run dev and use http://localhost:3001`
    ) as Error & { payload?: { latestUpdate?: string } };
    error.payload = data;
    throw error;
  }
  return data as T;
}

function isLocalNewer(archive: LocalArchive | null, serverStamp: string): archive is LocalArchive {
  return Boolean(archive && archive.savedAt > serverStamp);
}

export async function fetchHealth(verify = false): Promise<StorageHealth> {
  return request<StorageHealth>(verify ? '/api/health?verify=1' : '/api/health');
}

export async function publishLocalGit(): Promise<{
  committed: boolean;
  pushed: boolean;
  message: string;
}> {
  return request('/api/admin/publish-git', { method: 'POST' });
}

export async function saveLocalArchive(
  stories: Story[],
  suggestions: VisitorSuggestion[],
  options?: { bump?: boolean; removeSuggestionId?: string }
): Promise<void> {
  const previous = await readArchive();
  const removed = new Set(previous?.removedSuggestionIds || []);
  if (options?.removeSuggestionId) removed.add(options.removeSuggestionId);
  const savedAt = options?.bump
    ? new Date().toISOString()
    : newestStamp(stories, suggestions) || new Date().toISOString();
  await writeArchive({
    savedAt,
    stories,
    suggestions,
    removedSuggestionIds: options?.bump ? [...removed] : [],
  });
}

export async function reconcileAdminArchive(
  serverStories: Story[],
  serverSuggestions: VisitorSuggestion[],
  health?: StorageHealth | null
): Promise<{ stories: Story[]; suggestions: VisitorSuggestion[]; restored: boolean }> {
  const archive = await readArchive();
  const serverStamp = newestStamp(serverStories, serverSuggestions);

  // Only auto-restore from browser backup if the server is running in non-persistent
  // container mode (e.g. Render free tier without MongoDB/GitHub/Disk) and wiped back.
  if (health && !health.persistent && isLocalNewer(archive, serverStamp)) {
    const res = await pushArchive(archive);
    return {
      stories: res.stories,
      suggestions: res.suggestions,
      restored: true,
    };
  }

  await saveLocalArchive(serverStories, serverSuggestions);
  return { stories: serverStories, suggestions: serverSuggestions, restored: false };
}

export async function pushArchive(archive: {
  stories: Story[];
  suggestions: VisitorSuggestion[];
  removedSuggestionIds?: string[];
}): Promise<{ stories: Story[]; suggestions: VisitorSuggestion[] }> {
  return request<{ restored: boolean; stories: Story[]; suggestions: VisitorSuggestion[] }>(
    '/api/admin/archive',
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stories: archive.stories,
        suggestions: archive.suggestions,
        removedSuggestionIds: archive.removedSuggestionIds || [],
      }),
    }
  );
}

export async function fetchStories(params?: { theme?: string; q?: string }): Promise<Story[]> {
  const sp = new URLSearchParams();
  if (params?.theme && params.theme !== 'all') sp.set('theme', params.theme);
  if (params?.q && params.q.trim()) sp.set('q', params.q.trim());
  const qs = sp.toString();

  try {
    const data = await request<{ stories: Story[]; latestUpdate?: string }>(
      `/api/stories${qs ? `?${qs}` : ''}`
    );
    return data.stories;
  } catch (err) {
    const archive = await readArchive();
    if (archive) return filterPublishedStories(archive.stories, params);
    throw err;
  }
}

export async function fetchStoryBySlug(slug: string): Promise<{
  story: Story;
  prevStory: StoryNavRef | null;
  nextStory: StoryNavRef | null;
}> {
  try {
    const data = await request<{
      story: Story;
      prevStory: StoryNavRef | null;
      nextStory: StoryNavRef | null;
    }>(`/api/stories/${encodeURIComponent(slug)}`);
    return {
      story: data.story,
      prevStory: data.prevStory,
      nextStory: data.nextStory,
    };
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Cannot reach the API')) {
      const archive = await readArchive();
      if (archive) {
        const local = storyFromArchive(archive, slug);
        if (local) return local;
      }
    }
    throw err;
  }
}

export async function checkAdminAuth(): Promise<boolean> {
  const data = await request<{ authenticated: boolean }>('/api/auth/me');
  return data.authenticated;
}

export async function loginAdmin(password: string): Promise<boolean> {
  const data = await request<{ authenticated: boolean }>('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  return data.authenticated;
}

export async function logoutAdmin(): Promise<void> {
  await request('/api/auth/logout', { method: 'POST' });
}

export async function fetchAdminStories(): Promise<Story[]> {
  const data = await request<{ stories: Story[] }>('/api/admin/stories');
  return data.stories;
}

export async function createStory(payload: Partial<Story>): Promise<Story> {
  const data = await request<{ story: Story }>('/api/stories', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return data.story;
}

export async function updateStory(id: string, payload: Partial<Story>): Promise<Story> {
  const data = await request<{ story: Story }>(`/api/stories/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return data.story;
}

export async function deleteStory(id: string): Promise<void> {
  await request(`/api/stories/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function uploadProfileImage(file: File): Promise<string> {
  const formData = new FormData();
  formData.append('image', file);
  const res = await fetch('/api/upload', {
    method: 'POST',
    credentials: 'include',
    body: formData,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || 'Failed to upload image.');
  }
  return data.url as string;
}

export async function submitVisitorSuggestion(payload: {
  type: 'creator' | 'question';
  creatorName: string;
  creatorContact: string;
  theme: string;
  reason: string;
  questions: string[];
  submittedBy: string;
}): Promise<{ submitted: boolean; id: string }> {
  return request('/api/suggestions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function fetchAdminSuggestions(): Promise<VisitorSuggestion[]> {
  const data = await request<{ suggestions: VisitorSuggestion[] }>('/api/admin/suggestions');
  return data.suggestions;
}

export async function updateSuggestionStatus(
  id: string,
  status: 'new' | 'reviewed'
): Promise<VisitorSuggestion> {
  const data = await request<{ suggestion: VisitorSuggestion }>(
    `/api/admin/suggestions/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    }
  );
  return data.suggestion;
}

export async function deleteSuggestion(id: string): Promise<void> {
  await request(`/api/admin/suggestions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
