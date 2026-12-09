// An in-memory localStorage for the node test runner. @capacitor/preferences falls back to the web
// implementation (window.localStorage) outside a device, so the library/history code can be
// exercised for real. Import before the module under test; call resetStorage() between tests.
const data = new Map<string, string>();

const storage = {
  get length() { return data.size; },
  key: (i: number) => Array.from(data.keys())[i] ?? null,
  getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
  setItem: (k: string, v: string) => { data.set(k, String(v)); },
  removeItem: (k: string) => { data.delete(k); },
  clear: () => data.clear()
};

const g = globalThis as Record<string, unknown>;
g.localStorage = storage;
g.window = g.window ?? globalThis;

export const resetStorage = (): void => data.clear();
