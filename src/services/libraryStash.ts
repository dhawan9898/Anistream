// libraryStash.ts - Keeps one account's library apart while another is signed in on this device.

export function createLibraryStash(deps: {
  hasData: () => Promise<boolean>;
  exportData: () => Promise<string>;
  /** Adds a backup to what is here. */
  importData: (json: string) => Promise<unknown>;
  clear: () => Promise<void>;
  load: (name: string) => Promise<string | null>;
  save: (name: string, text: string | null) => Promise<void>;
}) {
  const saved = async (userId: string): Promise<string[]> => JSON.parse((await deps.load(userId)) || '[]') as string[];
  return {
    hasData: deps.hasData,
    async setAside(userId: string): Promise<void> {
      // Added to any copy still there, never over it; the device is cleared only once it is saved.
      await deps.save(userId, JSON.stringify([...await saved(userId), await deps.exportData()]));
      await deps.clear();
    },
    async takeBack(userId: string): Promise<void> {
      const copies = await saved(userId);
      if (copies.length === 0) return;
      for (const copy of copies) await deps.importData(copy);
      await deps.save(userId, null);
    }
  };
}
