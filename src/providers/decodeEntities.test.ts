import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeHtmlEntities } from './aniCliCore.ts';

test('decodes common entities', () => {
  assert.equal(decodeHtmlEntities('Fate &amp; Zero &#039;s &quot;x&quot; &#x27;'), 'Fate & Zero \'s "x" \'');
});
test('does not decode twice', () => {
  assert.equal(decodeHtmlEntities('&amp;lt;b&amp;gt;'), '&lt;b&gt;');
});
test('astral code points and invalid references are safe', () => {
  assert.equal(decodeHtmlEntities('&#x1F600;'), '😀');
  assert.equal(decodeHtmlEntities('&#99999999;'), '&#99999999;');
  assert.equal(decodeHtmlEntities(''), '');
});
