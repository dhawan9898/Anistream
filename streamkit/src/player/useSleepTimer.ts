// The sleep timer as the web player uses it: what to show, and the calls from the <video>'s events.
import { useState, type RefObject } from 'react';
import { playerSleep } from './sleepTimer.ts';

export function useSleepTimer(videoRef: RefObject<HTMLVideoElement | null>) {
  const read = () => ({ choice: playerSleep.choice, label: playerSleep.label(Date.now()) });
  const [state, setState] = useState(read);
  const refresh = () => {
    const next = read();
    setState(prev => (prev.choice === next.choice && prev.label === next.label ? prev : next));
  };
  return {
    ...state,
    set: (choice: number) => {
      playerSleep.set(choice, Date.now(), videoRef.current);
      refresh();
    },
    /** From onTimeUpdate: no timer of its own. */
    tick: () => {
      const video = videoRef.current;
      if (!video) return;
      playerSleep.tick(video, Date.now());
      refresh();
    },
    /** The viewer presses play after the time ran out while paused: it must not pause again. */
    beforePlay: () => {
      if (!playerSleep.isDue(Date.now())) return;
      playerSleep.cancel(videoRef.current);
      refresh();
    },
    /** From onEnded. True: stay here, the timer was set to stop at the end. */
    ended: (): boolean => {
      if (!playerSleep.stopsAtEnd()) return false;
      playerSleep.cancel(videoRef.current);
      refresh();
      return true;
    }
  };
}
