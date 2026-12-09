import '../testing/dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSearchResults, parseSkipRange, sortEpisodes, pickSameTitle, toWebUrl, type AnimeItem
} from './aniCliCore.ts';
import { parseDetailPage } from './catalogService.ts';

const card = (slug: string, title: string, opts: { poster?: string; sub?: string; dub?: string; eps?: string; type?: string } = {}) => `
  <div class="flw-item">
    <div class="film-poster"><img data-src="${opts.poster ?? 'https://img.example/' + slug + '.jpg'}"></div>
    <div class="tick">${opts.sub ? `<div class="tick-sub">${opts.sub}</div>` : ''}${opts.dub ? `<div class="tick-dub">${opts.dub}</div>` : ''}${opts.eps ? `<div class="tick-eps">${opts.eps}</div>` : ''}</div>
    <div class="film-detail">
      <h3 class="film-name"><a href="/${slug}" title="${title}">${title}</a></h3>
      <div class="fd-infor"><span class="fdi-item">${opts.type ?? 'TV'}</span></div>
    </div>
  </div>`;

test('search results: reads id, title, poster, path, type and episode counts', () => {
  const [a] = parseSearchResults(card('one-piece-100', 'One Piece', { sub: '1100', dub: '1000', type: 'movie' }));
  assert.equal(a.id, 'one-piece-100');
  assert.equal(a.title, 'One Piece');
  assert.equal(a.path, '/one-piece-100');
  assert.equal(a.poster, 'https://img.example/one-piece-100.jpg');
  assert.equal(a.type, 'Movie');
  assert.equal(a.subCount, 1100);
  assert.equal(a.dubCount, 1000);
});

test('search results: no dub badge means 0 dubs, and the eps badge stands in for subs', () => {
  const [a] = parseSearchResults(card('x-1', 'Xx', { eps: '12' }));
  assert.equal(a.dubCount, 0);
  assert.equal(a.subCount, 12);
});

test('search results: duplicates, junk cards and the sidebar are dropped, entities decoded', () => {
  const html = `<div>${card('a-1', 'Fate &amp; Zero')}${card('a-1', 'Fate &amp; Zero')}
    ${card('b-2', 'B Title', { poster: 'data:nope' })}${card('c-3', 'C')}</div>
    <div id="main-sidebar">${card('side-9', 'Sidebar Show')}</div>`;
  const out = parseSearchResults(html);
  assert.deepEqual(out.map(r => r.id), ['a-1']);
  assert.equal(out[0].title, 'Fate & Zero');
});

test('search results: protocol-relative posters are accepted; lazy data-src beats src', () => {
  const html = card('d-4', 'Dd Show', { poster: '//cdn.example/d.jpg' }).replace('<img ', '<img src="https://placeholder/x.gif" ');
  assert.equal(parseSearchResults(html)[0].poster, '//cdn.example/d.jpg');
});

test('search results: empty or script-only input gives an empty list', () => {
  assert.deepEqual(parseSearchResults(''), []);
  assert.deepEqual(parseSearchResults('<script>alert(1)</script>'), []);
});

test('skip ranges accept objects, pairs and numeric strings, and reject empty or inverted ones', () => {
  assert.deepEqual(parseSkipRange({ start: 10, end: 90 }), { start: 10, end: 90 });
  assert.deepEqual(parseSkipRange([5, 60]), { start: 5, end: 60 });
  assert.deepEqual(parseSkipRange({ start: '3', end: '45.5' }), { start: 3, end: 45.5 });
  assert.deepEqual(parseSkipRange({ startTime: 1, endTime: 2 }), { start: 1, end: 2 });
  assert.equal(parseSkipRange({ start: 0, end: 0 }), undefined);
  assert.equal(parseSkipRange({ start: 50, end: 10 }), undefined);
  assert.equal(parseSkipRange({ start: -1, end: 10 }), undefined);
  assert.equal(parseSkipRange({ start: 'a', end: 10 }), undefined);
  assert.equal(parseSkipRange(null), undefined);
  assert.equal(parseSkipRange('x'), undefined);
});

test('episodes sort by number; unnumbered ones keep their order after the numbered ones', () => {
  const ep = (number: string, id = number) => ({ id, number, title: number });
  const sorted = sortEpisodes([ep('10'), ep('SP', 'a'), ep('2'), ep('OVA', 'b'), ep('1.5'), ep('1')]);
  assert.deepEqual(sorted.map(e => e.number), ['1', '1.5', '2', '10', 'SP', 'OVA']);
  assert.deepEqual(sortEpisodes([]), []);
});

test('pickSameTitle matches by slug or name, never just the first result', () => {
  const r = (id: string, title: string) => ({ id, title, poster: '', path: '/' + id }) as AnimeItem;
  const results = [r('naruto-shippuden-355', 'Naruto: Shippuden'), r('naruto-677', 'Naruto')];
  assert.equal(pickSameTitle(results, 'naruto')?.id, 'naruto-677');
  assert.equal(pickSameTitle(results, 'Naruto Shippuden')?.id, 'naruto-shippuden-355');
  assert.equal(pickSameTitle(results, 'bleach'), undefined);
  assert.equal(pickSameTitle(results, '   '), undefined);
});

test('toWebUrl only returns http(s) addresses', () => {
  assert.equal(toWebUrl('/a/b.m3u8', 'https://x.example/base/'), 'https://x.example/a/b.m3u8');
  assert.equal(toWebUrl('//cdn.example/v.mp4', 'https://x.example'), 'https://cdn.example/v.mp4');
  assert.equal(toWebUrl('javascript:alert(1)', 'https://x.example'), null);
  assert.equal(toWebUrl('data:text/html,hi', 'https://x.example'), null);
  assert.equal(toWebUrl('  ', 'https://x.example'), null);
});

test('detail page: description, genres, season switcher and related titles', () => {
  const html = `
    <div class="anisc-detail"><div class="film-description"><div class="text"> A story. </div></div>
      <div class="film-stats"><span class="tick-sub">12</span><span class="tick-dub">10</span><span class="tick-eps">12</span></div></div>
    <div class="anisc-info"><a href="/genre/action" title="Action">Action</a><a href="/genre/action">Action</a><a href="/genre/drama">Drama</a></div>
    <div class="os-list">
      <a class="os-item" href="/show-1" title="Show"><div class="title">Season 1</div><div class="season-poster" style="background-image:url('https://img.example/s1.jpg')"></div></a>
      <a class="os-item" href="/show-2"><div class="title">Season 2</div><div class="season-poster" style="background-image:url(https://img.example/s2.jpg)"></div></a>
      <a class="os-item" href="/genres/x"><div class="title">Bad</div></a>
    </div>
    <div class="block_area"><div class="cat-heading">Related Anime</div>
      <ul><li><div class="film-poster"><img data-src="https://img.example/r.jpg"></div><div class="film-name"><a href="/rel-9" title="Related One">Related One</a></div></li></ul></div>
    <div class="block_area"><div class="cat-heading">Recommended for you</div>${card('rec-5', 'Rec Show')}</div>`;
  const d = parseDetailPage(html);
  assert.equal(d.description, 'A story.');
  assert.deepEqual(d.genres, ['Action', 'Drama']);
  assert.equal(d.subCount, 12);
  assert.equal(d.dubCount, 10);
  assert.equal(d.episodesCount, 12);
  assert.deepEqual(d.seasons.map(s => [s.id, s.title, s.poster]), [
    ['show-1', 'Show', 'https://img.example/s1.jpg'],
    ['show-2', 'Season 2', 'https://img.example/s2.jpg']
  ]);
  assert.deepEqual(d.related.map(r => r.id), ['rel-9']);
  assert.deepEqual(d.recommended.map(r => r.id), ['rec-5']);
});

test('detail page: a page with none of the expected markup yields empty fields, not an error', () => {
  const d = parseDetailPage('<html><body>Blocked by firewall</body></html>');
  assert.equal(d.description, undefined);
  assert.deepEqual([d.genres, d.seasons, d.related, d.recommended], [[], [], [], []]);
});
