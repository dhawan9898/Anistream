// recentSearches.ts - The viewer's own recent searches, shown as chips on the Search screen (as in
// MangaPill). Kept on the device only; a blocked or full storage just means no chips.

const MAX = 8;
const MAX_LENGTH = 80;

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

/** Recent searches, newest first. Never throws; damaged data reads as none. */
export function getRecentSearches(key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(storage()?.getItem(key) || '[]');
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, MAX) : [];
  } catch { return []; }
}

/** Puts `query` first (case-insensitive duplicates dropped) and returns the new list. */
export function addRecentSearch(key: string, query: string): string[] {
  const text = query.trim().replace(/\s+/g, ' ').slice(0, MAX_LENGTH);
  if (text.length < 2) return getRecentSearches(key);
  const next = [text, ...getRecentSearches(key).filter(s => s.toLowerCase() !== text.toLowerCase())].slice(0, MAX);
  try { storage()?.setItem(key, JSON.stringify(next)); } catch { /* storage full or blocked */ }
  return next;
}

export function clearRecentSearches(key: string): void {
  try { storage()?.removeItem(key); } catch { /* blocked */ }
}
