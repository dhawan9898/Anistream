import test from 'node:test';
import assert from 'node:assert/strict';
import { pickPreferredQuality, qualityHeight } from './quality.ts';

test('quality labels read as heights', () => {
  assert.equal(qualityHeight('1080p'), 1080);
  assert.equal(qualityHeight('1080'), 1080);
  assert.equal(qualityHeight('FHD'), 1080);
  assert.equal(qualityHeight('4K'), 2160);
  assert.equal(qualityHeight('UHD'), 2160);
  assert.equal(qualityHeight('HD'), 720);
  assert.equal(qualityHeight(720), 720);
  assert.equal(qualityHeight('Auto'), 0);
  assert.equal(qualityHeight(undefined), 0);
});

test('the preference matches a rendition labelled another way', () => {
  const list = [{ quality: '360' }, { quality: '720' }, { quality: '1080' }];
  assert.equal(pickPreferredQuality(list, '1080p')?.quality, '1080');
  assert.equal(pickPreferredQuality(list, '720p')?.quality, '720');
});

test('without the exact height the best lower one is picked, never a higher one', () => {
  assert.equal(pickPreferredQuality([{ quality: '4K' }, { quality: '480p' }, { quality: '720p' }], '1080p')?.quality, '720p');
  assert.equal(pickPreferredQuality([{ quality: '1080p' }, { quality: '4K' }], '720p'), undefined);
});

test('Auto, an empty preference or no renditions pick nothing', () => {
  assert.equal(pickPreferredQuality([{ quality: '720' }], 'Auto'), undefined);
  assert.equal(pickPreferredQuality([{ quality: '720' }], ''), undefined);
  assert.equal(pickPreferredQuality([], '720p'), undefined);
  assert.equal(pickPreferredQuality(undefined, '720p'), undefined);
});
