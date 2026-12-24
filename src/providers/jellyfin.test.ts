import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createJellyfin, isLocalHost, isServerId, normalizeServerUrl, signIn, type ServerConfig } from './jellyfin.ts';

const SERIES = 'a'.repeat(32);
const EP1 = 'b'.repeat(32);
const EP2 = 'c'.repeat(32);
const MOVIE = 'd'.repeat(32);
const cfg: ServerConfig = { url: 'http://192.168.1.5:8096', token: 'tok', userId: 'u1', userName: 'me', serverName: 'Home', deviceId: 'dev' };

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

type Seen = { url: URL; init?: RequestInit };
function serve(answer: (url: URL, init?: RequestInit) => unknown): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({ url, init });
    const body = answer(url, init);
    return typeof body === 'number' ? new Response('', { status: body }) : new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return seen;
}

const episode = (Id: string, ParentIndexNumber: number, IndexNumber: number, extra = {}) => ({ Id, ParentIndexNumber, IndexNumber, Name: `E${IndexNumber}`, ...extra });
const media = {
  Id: EP1, Type: 'Episode', UserData: { PlaybackPositionTicks: 900_000_000 },
  MediaSources: [{ Id: EP1, Container: 'mkv,webm', MediaStreams: [
    { Type: 'Video', Index: 0 },
    { Type: 'Audio', Index: 1, Language: 'eng' },
    { Type: 'Audio', Index: 2, Language: 'jpn' },
    { Type: 'Subtitle', Index: 3, Language: 'spa', DisplayTitle: 'Spanish', IsTextSubtitleStream: true },
    { Type: 'Subtitle', Index: 4, Language: 'eng', DisplayTitle: 'English', IsTextSubtitleStream: true },
    { Type: 'Subtitle', Index: 5, Language: 'eng', DisplayTitle: 'Picture', IsTextSubtitleStream: false }
  ] }]
};

test('only its own ids are server ids', () => {
  assert.ok(isServerId(`jf-${SERIES}`));
  assert.ok(isServerId(`jf-${SERIES}-s2`));
  assert.ok(!isServerId('jf-short'));
  assert.ok(!isServerId('some-site-title-123'));
  assert.ok(!isServerId(undefined));
});

test('plain http is accepted only for hosts on the home network', () => {
  for (const host of ['192.168.1.2', '10.1.2.3', '172.20.0.1', '100.100.1.1', 'nas', 'media.local', 'box.tail1.ts.net', '::1', 'fd12:3456::1']) {
    assert.ok(isLocalHost(host), host);
  }
  for (const host of ['8.8.8.8', '172.32.0.1', 'example.com', '192.168.1.2.example.com', '2001:db8::1']) {
    assert.ok(!isLocalHost(host), host);
  }
  assert.equal(normalizeServerUrl(' 192.168.1.5:8096/ '), 'http://192.168.1.5:8096');
  assert.equal(normalizeServerUrl('media.example.com/jellyfin/'), 'https://media.example.com/jellyfin');
  assert.throws(() => normalizeServerUrl('http://media.example.com'), /https/);
  assert.throws(() => normalizeServerUrl('ftp://nas'), /http/);
  assert.throws(() => normalizeServerUrl('http://me:pw@nas'), /only the address/);
  assert.throws(() => normalizeServerUrl('  '), /address/);
});

test('signing in sends the password once, in the body, with the Jellyfin 12 header', async () => {
  const seen = serve(url => url.pathname === '/System/Info/Public'
    ? { ProductName: 'Jellyfin Server', ServerName: 'Home' }
    : { AccessToken: 'tok', User: { Id: 'u1', Name: 'Me' } });
  const result = await signIn('192.168.1.5:8096', ' me ', 'pw', 'dev', '2.0');
  assert.deepEqual(result, { url: 'http://192.168.1.5:8096', token: 'tok', userId: 'u1', userName: 'Me', serverName: 'Home', deviceId: 'dev' });
  const post = seen[1];
  assert.equal(post.url.pathname, '/Users/AuthenticateByName');
  assert.match(new Headers(post.init?.headers).get('Authorization')!, /^MediaBrowser Client="AniStream".*DeviceId="dev"/);
  assert.deepEqual(JSON.parse(String(post.init?.body)), { Username: 'me', Pw: 'pw' });
  assert.ok(!seen.some(s => s.url.href.includes('pw')));
});

test('signing in says what was wrong', async () => {
  serve(url => url.pathname === '/System/Info/Public' ? { ProductName: 'Jellyfin Server' } : 401);
  await assert.rejects(signIn('nas', 'me', 'bad', 'dev', '2.0'), /Wrong user name or password/);
  serve(() => ({ ProductName: 'Something else' }));
  await assert.rejects(signIn('nas', 'me', 'pw', 'dev', '2.0'), /Couldn't reach a Jellyfin server/);
});

test('each season is its own title, and episodes keep distinct numbers', async () => {
  serve(url => url.pathname === `/Shows/${SERIES}/Episodes`
    ? { Items: [
      episode(EP1, 0, 1), episode(EP1, 1, 1), episode(EP2, 1, 1), episode(MOVIE, 1, 2, { LocationType: 'Virtual' }),
      episode(EP2, 2, 1)
    ] }
    : { Items: [{ Id: SERIES, Name: 'Voyage', Type: 'Series' }] });
  const client = createJellyfin(cfg, '2.0');
  assert.deepEqual((await client.episodes(`jf-${SERIES}`)).map(e => e.number), ['1', '1.2']);
  assert.deepEqual((await client.episodes(`jf-${SERIES}-s2`)).map(e => e.id), [`jf-${EP2}`]);
  assert.deepEqual((await client.seasons(`jf-${SERIES}`)).map(s => [s.id, s.title]), [
    [`jf-${SERIES}-s0`, 'Voyage Specials'],
    [`jf-${SERIES}`, 'Voyage'],
    [`jf-${SERIES}-s2`, 'Voyage Season 2']
  ]);
});

test('the Android player gets the file itself, with text subtitles and English chosen', async () => {
  serve(() => ({ Items: [media] }));
  const stream = await createJellyfin(cfg, '2.0').stream(`jf-${EP1}`, 'sub', { native: true });
  const url = new URL(stream.streamUrl);
  assert.equal(url.pathname, `/Videos/${EP1}/stream.mkv`);
  assert.equal(url.searchParams.get('ApiKey'), 'tok');
  assert.equal(url.searchParams.get('api_key'), null);
  assert.equal(stream.quality, 'Original');
  assert.deepEqual(stream.subtitles.map(s => [s.label, !!s.default]), [['Spanish', false], ['English', true]]);
  assert.equal(stream.resumeSec, 90);
  assert.equal(stream.preferredAudio, 'jpn,ja');
  assert.equal(stream.hasDub, true);
  // Sub and Dub are one file, but their downloads must not share a saved copy.
  const dub = await createJellyfin(cfg, '2.0').stream(`jf-${EP1}`, 'dub', { native: true });
  assert.notEqual(dub.streamUrl, stream.streamUrl);
});

test('the web player, and a file that failed, get a transcode with the wanted audio track', async () => {
  serve(() => ({ Items: [media] }));
  const client = createJellyfin(cfg, '2.0');
  for (const options of [{ native: false }, { native: true, transcode: true }]) {
    const url = new URL((await client.stream(`jf-${EP1}`, 'sub', options)).streamUrl);
    assert.equal(url.pathname, `/Videos/${EP1}/master.m3u8`);
    assert.equal(url.searchParams.get('AudioStreamIndex'), '2');
  }
  const dub = new URL((await client.stream(`jf-${EP1}`, 'dub', { native: false })).streamUrl);
  assert.equal(dub.searchParams.get('AudioStreamIndex'), '1');
});

test('a title that has left the server says so', async () => {
  serve(() => ({ Items: [] }));
  await assert.rejects(createJellyfin(cfg, '2.0').episodes(`jf-${MOVIE}`), /no longer on your server/);
});

// Against a real server: JELLYFIN_URL, JELLYFIN_USER and JELLYFIN_PASSWORD, with at least one series.
test('a real Jellyfin server', { skip: !process.env.JELLYFIN_URL }, async () => {
  const { JELLYFIN_URL: address = '', JELLYFIN_USER: user = '', JELLYFIN_PASSWORD: password = '' } = process.env;
  const client = createJellyfin(await signIn(address, user, password, 'anistream-test', '0.0'), '0.0');
  const series = (await client.recent()).find(t => t.type === 'TV');
  assert.ok(series, 'the server needs a series');
  assert.ok((await client.titles(series.title)).some(t => t.id === series.id));
  const [first] = await client.episodes(series.id);
  assert.ok(first);
  for (const native of [true, false]) {
    const stream = await client.stream(first.id, 'sub', { native });
    const media = await fetch(stream.streamUrl, { headers: { Range: 'bytes=0-1023' } });
    assert.ok(media.ok, `${native ? 'file' : 'playlist'}: ${media.status}`);
    await media.body?.cancel();
    for (const sub of stream.subtitles) assert.match(await (await fetch(sub.src)).text(), /^WEBVTT/);
    await client.report('start', first.id, stream.playSessionId, 0);
    await client.report('progress', first.id, stream.playSessionId, 5);
    await client.report('stop', first.id, stream.playSessionId, 5);
  }
  await client.signOut();
});
