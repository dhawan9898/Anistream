import test from 'node:test';
import assert from 'node:assert/strict';
import { FADE_MS, SLEEP_END, SleepTimer, type SleepMedia } from './sleepTimer.ts';

const video = (): SleepMedia => ({ paused: false, volume: 0.8, pause() { this.paused = true; } });

test('fades over the last seconds, then pauses and gives the volume back', () => {
  const timer = new SleepTimer();
  const media = video();
  timer.set(15, 0);
  const end = 15 * 60_000;
  timer.tick(media, end - FADE_MS - 1);
  assert.equal(media.volume, 0.8);
  timer.tick(media, end - FADE_MS / 2);
  assert.equal(media.volume, 0.4);
  timer.tick(media, end - FADE_MS / 4);
  assert.equal(media.volume, 0.2);
  timer.tick(media, end);
  assert.equal(media.paused, true);
  assert.equal(media.volume, 0.8);
  assert.equal(timer.label(end), '');
});

test('turning it off during the fade gives the volume back', () => {
  const timer = new SleepTimer();
  const media = video();
  timer.set(15, 0);
  timer.tick(media, 15 * 60_000 - 1000);
  timer.cancel(media);
  assert.equal(media.volume, 0.8);
  assert.equal(media.paused, false);
});

test('"at the end" never pauses by time and stops what would start next', () => {
  const timer = new SleepTimer();
  const media = video();
  timer.set(SLEEP_END, 0);
  timer.tick(media, 10 ** 9);
  assert.equal(media.paused, false);
  assert.equal(media.volume, 0.8);
  assert.equal(timer.stopsAtEnd(), true);
  assert.equal(timer.label(0), 'At the end');
  timer.set(30, 0);
  assert.equal(timer.stopsAtEnd(), false);
});

test('the badge counts down in whole minutes', () => {
  const timer = new SleepTimer();
  timer.set(30, 0);
  assert.equal(timer.label(0), '30 min');
  assert.equal(timer.label(6 * 60_000 + 1), '24 min');
  assert.equal(timer.label(30 * 60_000 - 1), '1 min');
});
