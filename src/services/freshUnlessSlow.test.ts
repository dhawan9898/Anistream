import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshUnlessSlow } from './freshUnlessSlow.ts';

const after = <T>(ms: number, value: T) => new Promise<T>(resolve => setTimeout(() => resolve(value), ms));

test('a quick answer wins over the saved copy', async () => {
  assert.deepEqual(await freshUnlessSlow(after(1, 'new'), 'saved', 100), { value: 'new', standIn: false });
});

test('a slow answer lets the saved copy stand in; its late failure is not an unhandled error', async () => {
  const failing = after(40, null).then(() => { throw new Error('late'); });
  assert.deepEqual(await freshUnlessSlow<string>(failing, 'saved', 10), { value: 'saved', standIn: true });
  await after(50, null);
});

test('without a saved copy it waits for the network, and failures reach the caller', async () => {
  assert.deepEqual(await freshUnlessSlow(after(30, 'new'), null, 5), { value: 'new', standIn: false });
  await assert.rejects(freshUnlessSlow(Promise.reject(new Error('down')), 'saved', 50), /down/);
});
