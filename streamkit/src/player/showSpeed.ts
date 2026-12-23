// The speed a viewer picked, remembered per show. 1x is the default, so it is not stored.
const KEY = 'streamkit:show-speed';
export const SHOW_SPEED_LIMIT = 200;

// Kept as [title, speed] pairs, oldest first: an object would sort titles like "1923" to the front.
function read(): [string, number][] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list)
      ? list.filter((e): e is [string, number] => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'number' && e[1] > 0)
      : [];
  } catch {
    return [];
  }
}

export function getShowSpeed(title: string): number {
  return read().find(e => e[0] === title)?.[1] ?? 1;
}

/** Only for a speed the viewer picked; a passing one (held to speed up) is not saved. */
export function saveShowSpeed(title: string, rate: number): void {
  const list = read().filter(e => e[0] !== title);
  if (rate !== 1) list.push([title, rate]);
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(-SHOW_SPEED_LIMIT))); } catch { /* not kept */ }
}
