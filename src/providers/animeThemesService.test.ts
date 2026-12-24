import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAnimeThemesResponse } from './animeThemesService.ts';

test('parseAnimeThemesResponse sorts OP before ED by sequence and deduplicates artists/episodes', () => {
  const themes = parseAnimeThemesResponse({
    anime: [
      {
        animethemes: [
          {
            type: 'ED',
            sequence: 1,
            slug: 'ED1',
            song: { title: 'request', artists: [{ name: 'krage' }] },
            animethemeentries: [{ episodes: '1-12', nsfw: false, spoiler: false }]
          },
          {
            type: 'OP',
            slug: 'OP2',
            song: { title: 'ReawakeR', artists: [{ name: 'LiSA' }, { name: 'Felix' }, { name: 'LiSA' }] },
            animethemeentries: [{ episodes: '1-13', spoiler: true }, { episodes: '1-13' }]
          },
          {
            type: 'OP',
            sequence: 1,
            slug: 'OP1',
            song: { title: 'LEveL', artists: [{ name: 'SawanoHiroyuki[nZk]' }] },
            animethemeentries: [{ episodes: '1-12', nsfw: true }]
          },
          {
            type: 'INSERT',
            slug: 'IN1'
          }
        ]
      }
    ]
  });

  assert.equal(themes.length, 3);
  assert.equal(themes[0].slug, 'OP1');
  assert.equal(themes[0].nsfw, true);
  assert.equal(themes[1].slug, 'OP2');
  assert.equal(themes[1].sequence, 2);
  assert.deepEqual(themes[1].artists, ['LiSA', 'Felix']);
  assert.equal(themes[1].episodes, '1-13');
  assert.equal(themes[1].spoiler, true);
  assert.equal(themes[2].slug, 'ED1');
  assert.equal(themes[2].songTitle, 'request');
});

test('parseAnimeThemesResponse handles empty or malformed inputs safely', () => {
  assert.deepEqual(parseAnimeThemesResponse(null), []);
  assert.deepEqual(parseAnimeThemesResponse({}), []);
  assert.deepEqual(parseAnimeThemesResponse({ anime: [null, { animethemes: 'bad' }] }), []);
});
