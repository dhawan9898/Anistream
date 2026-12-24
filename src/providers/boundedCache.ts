// boundedCache.ts - Keeps the in-memory lookup caches from growing for as long
// as the app stays open. A Map iterates in insertion order, so the entries
// dropped are the ones added longest ago; anything dropped is simply looked
// up again (the disk cache answers most of those).
export function trimOldest<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done) return;
    map.delete(oldest.value);
  }
}

export function lruGet<K, V>(map: Map<K, V>, key: K): V | undefined {
  if (!map.has(key)) return undefined;
  const value = map.get(key)!;
  map.delete(key);
  map.set(key, value);
  return value;
}

export function lruSet<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  if (max <= 0) {
    map.delete(key);
    return;
  }
  map.delete(key);
  map.set(key, value);
  trimOldest(map, max);
}
