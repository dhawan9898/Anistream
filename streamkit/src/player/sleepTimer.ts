// Stops playback after a set time, or when what is playing ends. The web twin of
// streamkit/android/java/SleepTimer.java. Times are milliseconds from one clock (Date.now()).

export const SLEEP_MINUTES = [15, 30, 45, 60, 90];
export const SLEEP_OFF = 0;
export const SLEEP_END = -1;
/** The sound fades out over the last moments, rather than stopping mid-word. */
export const FADE_MS = 8_000;

/** The parts of a <video> the timer touches. */
export interface SleepMedia {
  paused: boolean;
  volume: number;
  pause(): void;
}

export class SleepTimer {
  private endsAt = -1;
  /** SLEEP_OFF, SLEEP_END or the minutes picked. */
  choice = SLEEP_OFF;
  // The volume before the fade began, to put back afterwards.
  private fadedFrom: number | null = null;

  /** `media`: what a running fade already turned down, so it gets its volume back. */
  set(choice: number, now: number, media?: SleepMedia | null): void {
    if (media && this.fadedFrom !== null) media.volume = this.fadedFrom;
    this.fadedFrom = null;
    this.choice = choice;
    this.endsAt = choice > 0 ? now + choice * 60_000 : -1;
  }

  cancel(media?: SleepMedia | null): void {
    this.set(SLEEP_OFF, 0, media);
  }

  /** Playback stops when this episode or film ends: nothing may start by itself after it. */
  stopsAtEnd(): boolean {
    return this.choice === SLEEP_END;
  }

  isDue(now: number): boolean {
    return this.endsAt >= 0 && now >= this.endsAt;
  }

  /** Call as playback moves on: fades the sound, then pauses and switches itself off. */
  tick(media: SleepMedia, now: number): void {
    if (this.endsAt < 0) return;
    if (this.isDue(now)) {
      if (!media.paused) media.pause();
      this.cancel(media);
      return;
    }
    const left = (this.endsAt - now) / FADE_MS;
    if (left < 1) {
      this.fadedFrom ??= media.volume;
      media.volume = this.fadedFrom * Math.max(0, left);
    }
  }

  /** What the badge says: "24 min", "1 min", "At the end"; "" when off. */
  label(now: number): string {
    if (this.stopsAtEnd()) return 'At the end';
    if (this.endsAt < 0) return '';
    return `${Math.max(1, Math.ceil((this.endsAt - now) / 60_000))} min`;
  }
}

// One for the whole player, so it survives the next episode (which can remount the player).
// The app cancels it when the viewer leaves the player.
export const playerSleep = new SleepTimer();
