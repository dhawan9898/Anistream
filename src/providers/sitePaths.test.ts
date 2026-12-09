import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSiteHost, parseEpisodeList, sitePathOf, stripInertTags } from './aniCliCore.ts';

test('links to the site under its new domain still count as site links', () => {
  assert.equal(isSiteHost('hianime.at', 'https://hianime.at'), true);
  assert.equal(isSiteHost('www.hianime.fm', 'https://hianime.at'), true);
  assert.equal(isSiteHost('hianime.fm', 'https://hianime.at'), true);
  // Never a different site, or a subdomain trick carrying the same name.
  assert.equal(isSiteHost('example.com', 'https://hianime.at'), false);
  assert.equal(isSiteHost('hianime.evil.example', 'https://hianime.at'), false);
  assert.equal(isSiteHost('evil-hianime.fm', 'https://hianime.at'), false);
});

test('sitePathOf keeps the path of absolute links on a mirror domain', () => {
  assert.equal(sitePathOf('https://hianime.fm/one-piece-1'), '/one-piece-1');
  assert.equal(sitePathOf('/genres/action'), '/genres/action');
  assert.equal(sitePathOf('https://example.com/one-piece-1'), '');
  assert.equal(sitePathOf(''), '');
});

test('parsed pages lose the tags that make the WebView fetch the site bundles', () => {
  const html = '<head><link rel="modulepreload" href="https://hianime.fm/build/a.js"/><link rel="stylesheet" href="x.css">'
    + '<script src="https://hianime.fm/build/b.js"></script><style>.a{}</style></head>'
    + '<body><div class="film-detail"><a href="/x-1" title="X">X</a></div><script>var a = "<div>";</script></body>';
  const out = stripInertTags(html);
  assert.ok(!/<link|<script|<style/i.test(out), out);
  assert.ok(out.includes('<div class="film-detail"><a href="/x-1" title="X">X</a></div>'));
});

test('a damaged saved episode list is rejected or cleaned instead of reaching the screens', () => {
  assert.deepEqual(parseEpisodeList('[{"id":"1","number":"1"},null,{"id":2},"x"]'), [{ id: '1', number: '1' }]);
  assert.throws(() => parseEpisodeList('{"not":"a list"}'));
  assert.throws(() => parseEpisodeList('not json'));
});
