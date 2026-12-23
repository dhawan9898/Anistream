import test from 'node:test';
import assert from 'node:assert/strict';
import { getShowSpeed, saveShowSpeed, SHOW_SPEED_LIMIT } from './showSpeed.ts';

const store = new Map<string, string>();
const storage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); }
};
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });

test('a speed is remembered per show, and 1x forgets it', () => {
  store.clear();
  saveShowSpeed('Dark', 1.25);
  assert.equal(getShowSpeed('Dark'), 1.25);
  assert.equal(getShowSpeed('Lost'), 1);
  saveShowSpeed('Dark', 1);
  assert.equal(getShowSpeed('Dark'), 1);
  assert.equal([...store.values()][0], '[]');
});

test('only the newest shows are kept, numeric titles too', () => {
  store.clear();
  saveShowSpeed('first', 1.5);
  for (let i = 0; i < SHOW_SPEED_LIMIT; i++) saveShowSpeed(String(i), 1.5);
  assert.equal(getShowSpeed('first'), 1);
  assert.equal(getShowSpeed('0'), 1.5);
});

test('broken or blocked storage is not an error', () => {
  store.clear();
  store.set('streamkit:show-speed', '{oops');
  assert.equal(getShowSpeed('Dark'), 1);
  Object.defineProperty(globalThis, 'localStorage', { get() { throw new Error('blocked'); }, configurable: true });
  saveShowSpeed('Dark', 1.5);
  assert.equal(getShowSpeed('Dark'), 1);
});
