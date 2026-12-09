import test from 'node:test';
import assert from 'node:assert/strict';
import { pickSameTitle, sortEpisodes, type AnimeItem, type EpisodeItem } from './aniCliCore.ts';

const ep = (number: string): EpisodeItem => ({ id: `id${number}`, number, title: `Episode ${number}` });

test('episodes sort by number; unnumbered ones keep their place after the numbered', () => {
  const sorted = sortEpisodes([ep('10'), ep('SP'), ep('2'), ep('1.5'), ep('OVA'), ep('1')]);
  assert.deepEqual(sorted.map(e => e.number), ['1', '1.5', '2', '10', 'SP', 'OVA']);
});

test('only the same title is taken from search results, never just the first', () => {
  const results = [
    { id: 'one-piece-film-red-18236', title: 'One Piece Film: Red' },
    { id: 'one-piece-100', title: 'One Piece' }
  ] as AnimeItem[];
  assert.equal(pickSameTitle(results, 'One Piece')?.id, 'one-piece-100');
  assert.equal(pickSameTitle(results, 'one-piece-100')?.id, 'one-piece-100');
  assert.equal(pickSameTitle(results, 'Naruto'), undefined);
  assert.equal(pickSameTitle(results, ''), undefined);
});

test('stream addresses from embeds must be web addresses', async () => {
  const { toWebUrl } = await import('./aniCliCore.ts');
  assert.equal(toWebUrl('https://cdn.example/a.m3u8', 'https://embed.example/'), 'https://cdn.example/a.m3u8');
  assert.equal(toWebUrl('/hls/a.m3u8', 'https://embed.example/'), 'https://embed.example/hls/a.m3u8');
  assert.equal(toWebUrl('javascript:alert(1)', 'https://embed.example/'), null);
  assert.equal(toWebUrl('   ', 'https://embed.example/'), null);
});
