// syncWrite.ts - Writes a sync's merged state to the device, unless something changed meanwhile.
import { sameCollection, type CollectionSpec, type Json } from './cloudMerge.ts';

export function createSyncWriter(deps: {
  specs: Record<string, CollectionSpec>;
  /** The player's Enhance settings, kept by the native side; undefined where there are none. */
  readEnhance: () => Promise<string | undefined>;
  writeEnhance: (json: string) => Promise<void>;
  /** Writes the rest; false when it is no longer what was merged. */
  apply: (rest: Record<string, Json>, seen: Record<string, Json>) => Promise<boolean>;
}) {
  return async (state: Record<string, Json>, seen: Record<string, Json>): Promise<boolean> => {
    const { enhance, ...rest } = state;
    // A player setting changed during the sync would be overwritten by the older merge.
    const changed = async () => {
      if (seen.enhance === undefined) return false;
      const now = await deps.readEnhance();
      return now !== undefined && !sameCollection(deps.specs.enhance, now, seen.enhance);
    };
    if (await changed()) return false;
    if (!(await deps.apply(rest, seen))) return false;
    if (typeof enhance === 'string' && !sameCollection(deps.specs.enhance, enhance, seen.enhance)) {
      if (await changed()) return false;
      await deps.writeEnhance(enhance);
    }
    return true;
  };
}
