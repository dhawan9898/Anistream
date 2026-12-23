// releaseNotes.ts - Turns a GitHub release body into a few lines a viewer can read.
//
// The release workflow writes the body for developers: install instructions, then under "## What's
// changed" every commit subject as a "### " heading followed by its full message. The "What's new" dialog
// shows only the subjects, as plain bullet points.

const MAX_ITEMS = 8;

/** Removes Markdown emphasis, code and link syntax from one line. */
export function plainText(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(^|\s)[*_](\S[^*_]*)[*_](?=\s|$)/g, '$1$2')
    .replace(/^#+\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .trim();
}

/**
 * The changes listed in a release body, as plain sentences: the "### subject" headings (one per
 * commit); else bullet points; else the body's prose lines.
 */
export function userFacingNotes(body: string | null | undefined): { items: string[]; more: number } {
  if (!body) return { items: [], more: 0 };
  const lines = body.replace(/\r/g, '').split('\n');
  // Only what sits under "What's changed", when the body has that section.
  const start = lines.findIndex(l => /^#{1,3}\s*what'?s (changed|new)/i.test(l.trim()));
  const level = (l: string) => /^(#{1,6})\s/.exec(l.trim())?.[1].length ?? 0;
  const top = start >= 0 ? level(lines[start]) || 3 : 2;
  const section: string[] = [];
  for (let i = start >= 0 ? start + 1 : 0; i < lines.length; i++) {
    const l = lines[i];
    if (start >= 0 && level(l) > 0 && level(l) <= top) break; // next section of the same rank
    section.push(l);
  }

  const skip = (s: string) => !s || /^merge (pull request|branch)/i.test(s) || /^(co-authored-by|claude-session|signed-off-by):/i.test(s);
  const pick = (re: RegExp) => section.filter(l => re.test(l.trim())).map(l => plainText(l)).filter(s => !skip(s));

  let items = section.filter(l => level(l) > top).map(plainText).filter(s => !skip(s));
  if (items.length === 0) items = pick(/^[-*+]\s+\S/);
  if (items.length === 0) {
    items = section.map(l => l.trim()).filter(l => l && !/^#/.test(l)).map(plainText).filter(s => !skip(s));
  }
  // Same subject twice (a fix pushed again) shows once.
  items = [...new Set(items)];
  return { items: items.slice(0, MAX_ITEMS), more: Math.max(0, items.length - MAX_ITEMS) };
}
