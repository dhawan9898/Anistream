// quality.ts - Quality labels and the "Default Quality" preference, shared by both apps.
//
// Sources label renditions every which way ("1080", "1080p", "FHD", "4K", "UHD (2160)"), while the
// setting stores "1080p". Comparing the strings meant the preference only applied when a source
// happened to spell it the same way. Everything here compares heights instead.

/** The height a quality label stands for (2160 for "4K"), or 0 when it names none ("Auto"). */
export function qualityHeight(label: string | number | null | undefined): number {
  if (typeof label === 'number') return Number.isFinite(label) && label > 0 ? Math.round(label) : 0;
  const s = String(label ?? '').trim();
  if (!s) return 0;
  if (/\b8k\b/i.test(s)) return 4320;
  if (/\b(?:4k|uhd)\b/i.test(s)) return 2160;
  if (/\b2k\b/i.test(s)) return 1440;
  const digits = s.match(/\d{3,4}/);
  if (digits) return parseInt(digits[0], 10);
  if (/\bfhd\b|full\s*hd/i.test(s)) return 1080;
  if (/\bhd\b/i.test(s)) return 720;
  if (/\bsd\b/i.test(s)) return 480;
  return 0;
}

/**
 * The rendition the preference asks for: the same height when offered, else the best one below it
 * (the preference also caps data use, so it never picks a higher one), else none - the stream's own
 * default then plays. "Auto" or an empty preference picks nothing.
 */
export function pickPreferredQuality<T extends { quality?: string | number | null }>(renditions: readonly T[] | undefined, preferred: string | null | undefined): T | undefined {
  const want = qualityHeight(preferred);
  if (!want || !renditions?.length) return undefined;
  let best: T | undefined;
  let bestHeight = 0;
  for (const r of renditions) {
    const h = qualityHeight(r.quality);
    if (h === want) return r;
    if (h > 0 && h < want && h > bestHeight) { best = r; bestHeight = h; }
  }
  return best;
}
