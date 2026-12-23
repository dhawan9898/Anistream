import '../testing/storage.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { officialSourcesFrom, saveYouTubePlace, youTubePlace, youTubeSourceOf } from './officialSources.ts';

const list = 'PLwLSw1_eDZl2Ztzbh2ENIsCNB_lXpdD8t';

test('YouTube addresses give their playlist or video, channels and other sites give nothing', () => {
  assert.deepEqual(youTubeSourceOf(`https://www.youtube.com/playlist?list=${list}`), { playlistId: list });
  assert.deepEqual(youTubeSourceOf(`https://www.youtube.com/watch?v=abcdefghijk&list=${list}`), { playlistId: list });
  assert.deepEqual(youTubeSourceOf('https://youtu.be/abcdefghijk'), { videoId: 'abcdefghijk' });
  assert.deepEqual(youTubeSourceOf('https://www.youtube.com/watch?v=abcdefghijk&list=RDabcdefghijk'), { videoId: 'abcdefghijk' });
  assert.equal(youTubeSourceOf('https://www.youtube.com/@MuseAsia'), null);
  assert.equal(youTubeSourceOf(`https://youtube.com.example.org/playlist?list=${list}`), null);
  assert.equal(youTubeSourceOf('not an address'), null);
});

test('only working streaming links are kept, in-app ones first', () => {
  const out = officialSourcesFrom([
    { site: 'Official Site', url: 'https://example.jp', type: 'INFO' },
    { site: 'Crunchyroll', url: 'http://www.crunchyroll.com/x', type: 'STREAMING' },
    { site: 'Crunchyroll', url: 'https://www.crunchyroll.com/x', type: 'STREAMING' },
    { site: 'Old', url: 'https://old.example', type: 'STREAMING', isDisabled: true },
    { site: 'Bad', url: 'javascript:alert(1)', type: 'STREAMING' },
    null,
    { site: 'YouTube', url: `https://www.youtube.com/playlist?list=${list}`, type: 'STREAMING', notes: 'Muse Asia', language: 'English' }
  ]);
  assert.deepEqual(out.map(s => [s.name, s.url, s.note]), [
    ['YouTube', `https://www.youtube.com/playlist?list=${list}`, 'Muse Asia • English'],
    ['Crunchyroll', 'https://www.crunchyroll.com/x', undefined]
  ]);
  assert.deepEqual(out[0].youTube, { playlistId: list });
  assert.deepEqual(officialSourcesFrom(undefined), []);
});

test('in India the India channel comes first, and a channel front page is left out', () => {
  const links = [
    { site: 'YouTube', url: 'https://www.youtube.com/@onepieceofficial', type: 'STREAMING' },
    { site: 'YouTube', url: `https://www.youtube.com/playlist?list=${list}A`, type: 'STREAMING', notes: 'Muse Asia' },
    { site: 'YouTube', url: `https://www.youtube.com/playlist?list=${list}B`, type: 'STREAMING', notes: 'Muse India' }
  ];
  assert.deepEqual(officialSourcesFrom(links, 'IN').map(s => s.note), ['Muse India', 'Muse Asia']);
  assert.deepEqual(officialSourcesFrom(links, 'SG').map(s => s.note), ['Muse Asia', 'Muse India']);
});

test('a playlist resumes at its episode, and a barely started one from the top', () => {
  const s = { playlistId: list };
  saveYouTubePlace(s, { index: 0, seconds: 12, duration: 1400 });
  assert.equal(youTubePlace(s), undefined);
  saveYouTubePlace(s, { index: 3, seconds: 400.7, duration: 1400 });
  assert.deepEqual(youTubePlace(s), { index: 3, seconds: 400 });
  saveYouTubePlace(s, { index: 3, seconds: 1399, duration: 1400 });
  assert.deepEqual(youTubePlace(s), { index: 3, seconds: 0 });
});
