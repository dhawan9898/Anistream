import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainText, userFacingNotes } from './releaseNotes.ts';

// What .github/workflows/build-apk.yml writes.
const BODY = `Android anime streaming app (powered by ani-cli). Download **AniStream-v11.1.apk** below.

This is a beta. The app does not offer it as an update.

## What's changed

### Choose Sub or Dub on the title page

The sniffer now starts **two** providers side by side.
- an internal detail

### A list that stops loading can be tried again

### Choose Sub or Dub on the title page
`;

test('lists commit subjects only, without bodies or install text', () => {
  assert.deepEqual(userFacingNotes(BODY), {
    items: ['Choose Sub or Dub on the title page', 'A list that stops loading can be tried again'],
    more: 0
  });
});

test('falls back to bullet points, then to prose', () => {
  assert.deepEqual(userFacingNotes('- New **Library** tab\n- Fixed `crash`').items, ['New Library tab', 'Fixed crash']);
  assert.deepEqual(userFacingNotes('Small fixes and improvements.').items, ['Small fixes and improvements.']);
});

test('caps the list and says how many more there are', () => {
  const body = "## What's changed\n" + Array.from({ length: 11 }, (_, i) => `### Change ${i}`).join('\n');
  const { items, more } = userFacingNotes(body);
  assert.equal(items.length, 8);
  assert.equal(more, 3);
});

test('empty or missing body gives nothing', () => {
  assert.deepEqual(userFacingNotes(null), { items: [], more: 0 });
  assert.deepEqual(userFacingNotes(''), { items: [], more: 0 });
});

test('plainText strips links, code and emphasis', () => {
  assert.equal(plainText('See [the docs](https://x.y) for `npm test` and **bold** or _it_'), 'See the docs for npm test and bold or it');
});
