// tmdbClient.ts - Requests to TMDB, for story arcs (arcService) and official services (watchServices).
import { request } from 'streamkit/core/http.ts';

const TMDB = 'https://api.themoviedb.org/3';
const DEFAULT_TMDB_API_KEY = ''; // supplied at build time from the TMDB_API_KEY secret, never committed

export function apiKey(): string | undefined {
  try {
    const key = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_TMDB_API_KEY;
    if (key && key.trim()) return key.trim();
    return DEFAULT_TMDB_API_KEY;
  } catch {
    return DEFAULT_TMDB_API_KEY;
  }
}

// Lower case, accents folded ("Shippūden" = "Shippuden"), punctuation as spaces.
export const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export async function tmdb<T>(path: string, key: string): Promise<T> {
  const sep = path.includes('?') ? '&' : '?';
  const res = await request(`${TMDB}${path}${sep}api_key=${encodeURIComponent(key)}`, {}, { timeoutMs: 8000, retries: 1 });
  return (await res.json()) as T;
}
