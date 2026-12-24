import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAniZipResponse } from './aniZipService.ts';

test('parseAniZipResponse extracts cross-IDs, infers dominant season, and filters placeholder titles', () => {
  const parsed = parseAniZipResponse({
    mappings: {
      anilist_id: 151807,
      mal_id: '52299',
      kitsu_id: 46231,
      themoviedb_id: 127532,
      thetvdb_id: 389597,
      imdb_id: 'tt21209876',
      anidb_id: 17495
    },
    episodes: {
      '1': {
        seasonNumber: 2,
        title: { en: 'Aren\'t You E-Rank?', ja: 'E級ですよね?' },
        overview: 'First episode of season 2.',
        image: 'https://image.tmdb.org/t/p/w500/ep1.jpg',
        airDateUtc: '2025-01-04T15:00:00Z',
        runtime: 24
      },
      '2': {
        seasonNumber: 2,
        title: { en: 'Episode 2', 'x-jat': 'Real Romaji Title' },
        synopsis: 'Fallback synopsis.'
      },
      '3': {
        seasonNumber: 1,
        title: { en: 'TBA' }
      },
      'S1': {
        seasonNumber: 0,
        title: { en: 'Recap Special' }
      }
    }
  });

  assert.ok(parsed);
  assert.deepEqual(parsed.ids, {
    anilistId: 151807,
    malId: 52299,
    kitsuId: 46231,
    themoviedbId: 127532,
    tvdbId: 389597,
    imdbId: 'tt21209876',
    anidbId: 17495
  });
  assert.equal(parsed.seasonNumber, 2);
  assert.equal(parsed.episodes.get('1')?.title, "Aren't You E-Rank?");
  assert.equal(parsed.episodes.get('1')?.thumbnail, 'https://image.tmdb.org/t/p/w500/ep1.jpg');
  assert.equal(parsed.episodes.get('1')?.runtime, 24);
  assert.equal(parsed.episodes.get('2')?.title, 'Real Romaji Title');
  assert.equal(parsed.episodes.get('2')?.synopsis, 'Fallback synopsis.');
  assert.equal(parsed.episodes.has('3'), false);
  assert.equal(parsed.episodes.get('S1')?.title, 'Recap Special');
});

test('parseAniZipResponse prefers explicit top-level seasonNumber and rejects empty payloads', () => {
  assert.equal(parseAniZipResponse(null), null);
  assert.equal(parseAniZipResponse([]), null);
  assert.equal(parseAniZipResponse({ mappings: {}, episodes: {} }), null);

  const parsed = parseAniZipResponse({
    seasonNumber: 3,
    mappings: { mal_id: 21 },
    episodes: {
      '1': { seasonNumber: 1, title: { en: 'I\'m Luffy!' } }
    }
  });
  assert.ok(parsed);
  assert.equal(parsed.seasonNumber, 3);
  assert.equal(parsed.ids.malId, 21);
});
