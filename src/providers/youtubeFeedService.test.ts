import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYouTubeFeedXml } from './youtubeFeedService.ts';

const SAMPLE_FEED = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <entry>
    <id>yt:video:dQw4w9WgXcQ</id>
    <yt:videoId>dQw4w9WgXcQ</yt:videoId>
    <title>Episode 01 &amp; Preview &#39;Special&#39;</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"/>
    <published>2026-01-10T12:00:00+00:00</published>
    <media:group>
      <media:thumbnail url="https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" width="480" height="360"/>
    </media:group>
  </entry>
  <entry>
    <id>yt:video:dQw4w9WgXcQ</id>
    <title>Duplicate video should be ignored</title>
  </entry>
  <entry>
    <id>yt:video:abcdefghijk</id>
    <title><![CDATA[Episode 02 [Sub]]]></title>
    <link rel="alternate" href="javascript:alert(1)"/>
  </entry>
  <entry>
    <yt:videoId>invalid</yt:videoId>
    <title>Should be skipped</title>
  </entry>
</feed>`;

test('parseYouTubeFeedXml parses valid Atom entries, decodes entities/CDATA, deduplicates, and rejects unsafe links', () => {
  const entries = parseYouTubeFeedXml(SAMPLE_FEED);
  assert.equal(entries.length, 2);

  assert.deepEqual(entries[0], {
    videoId: 'dQw4w9WgXcQ',
    title: "Episode 01 & Preview 'Special'",
    published: '2026-01-10T12:00:00+00:00',
    thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
  });

  assert.equal(entries[1].videoId, 'abcdefghijk');
  assert.equal(entries[1].title, 'Episode 02 [Sub]');
  assert.equal(entries[1].url, 'https://www.youtube.com/watch?v=abcdefghijk');
});

test('parseYouTubeFeedXml returns empty array for empty or malformed XML', () => {
  assert.deepEqual(parseYouTubeFeedXml(''), []);
  assert.deepEqual(parseYouTubeFeedXml('<feed><entry><title>unclosed'), []);
});
