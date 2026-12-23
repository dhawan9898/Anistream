import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareSemver, needsNewerAndroid } from './updateService.ts';

test('compareSemver handles AniStream versioning', () => {
  assert.equal(compareSemver('v10.16', '10.15.0'), 1);
  assert.equal(compareSemver('10.15.0', '10.15.0'), 0);
  assert.equal(compareSemver('10.14.0', '10.15.0'), -1);
  assert.equal(compareSemver('v11.0.0', '10.15.0'), 1);
});

test('an update that needs a newer Android is not offered', () => {
  const notes = '### Install\nIt updates the previous version in place. Requires Android 8.0 or later.';
  assert.equal(needsNewerAndroid(notes, 'Mozilla/5.0 (Linux; Android 7.1.1; Nexus 5X) Chrome/119.0'), true);
  assert.equal(needsNewerAndroid(notes, 'Mozilla/5.0 (Linux; Android 8.0.0; Pixel) Chrome/130.0'), false);
  assert.equal(needsNewerAndroid(notes, 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/143.0'), false);
  assert.equal(needsNewerAndroid('Fixes.', 'Mozilla/5.0 (Linux; Android 7.0) Chrome/119.0'), false);
  assert.equal(needsNewerAndroid(notes, 'Mozilla/5.0 (Windows NT 10.0)'), false);
});
