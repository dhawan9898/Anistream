// What a viewer reads when a video does not start: one plain sentence, and whether being offline is
// the reason (then the way on is the Downloads page). The technical error goes to the error report.
// The native player has the same sentences for what fails while playing (PlayerScreen.showProblem).

export interface PlaybackProblem {
  text: string;
  offline: boolean;
}

export const OFFLINE_TEXT = "You're offline. Your downloads still work.";
/** For a video that was found but does not play in the player. */
export const CANT_PLAY_TEXT = "This video can't be played right now.";

export function playbackProblem(error: unknown, online: boolean, what: 'episode' | 'title' = 'title'): PlaybackProblem {
  if (!online) return { text: OFFLINE_TEXT, offline: true };
  const said = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
  if (/took too long|time(d)? ?out|abort/i.test(said)) {
    return { text: 'This is taking too long to start. Your connection may be slow.', offline: false };
  }
  if (/failed to fetch|network|connection|load failed/i.test(said)) {
    return { text: "We couldn't reach the servers. Check your connection and try again.", offline: false };
  }
  return { text: `This ${what} isn't available right now. Please try again in a little while.`, offline: false };
}

export const isOnline = (): boolean => typeof navigator === 'undefined' || navigator.onLine;
