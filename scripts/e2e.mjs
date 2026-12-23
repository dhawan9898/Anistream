// e2e.mjs - Drives the built web app in a headless browser against a faked streaming site.
//
//   npm run build
//   npm i --no-save playwright-core
//   CHROME_PATH=/path/to/chrome node scripts/e2e.mjs
//
// Unlike smoke.mjs (everything offline) this serves small HTML fixtures for the site's pages, so the
// core flows are checked end to end: Home loads titles, Search finds one, the title page lists its
// episodes, a title can be saved to My List and is still there after a reload. Exits non-zero on any
// failed step or uncaught page error. Screenshots land in ./e2e-shots.
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { extname, join, normalize } from 'node:path';

let chromium;
try { ({ chromium } = await import('playwright-core')); } catch {
  console.error('playwright-core is not installed: run `npm i --no-save playwright-core` first.');
  process.exit(2);
}
const executablePath = process.env.CHROME_PATH;
if (!executablePath) { console.error('Set CHROME_PATH to a Chrome/Chromium binary.'); process.exit(2); }

const DIST = join(process.cwd(), 'dist');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  try {
    const file = path === '/' || path === '\\' ? 'index.html' : path.slice(1);
    const body = await readFile(join(DIST, file));
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, r));
const origin = `http://localhost:${server.address().port}/`;

// ---- the faked site -------------------------------------------------------------------------
const SHOWS = [
  { slug: 'frieren-1001', title: 'Frieren Beyond Journey&#039;s End', shown: "Frieren Beyond Journey's End", eps: 28 },
  { slug: 'naruto-677', title: 'Naruto', shown: 'Naruto', eps: 220 },
  { slug: 'bleach-806', title: 'Bleach', shown: 'Bleach', eps: 366 },
  { slug: 'one-piece-100', title: 'One Piece', shown: 'One Piece', eps: 1100 }
];
const card = s => `<div class="flw-item"><div class="film-poster"><img data-src="https://img.example/${s.slug}.jpg"></div>
  <div class="tick"><div class="tick-sub">${s.eps}</div><div class="tick-dub">${s.eps}</div></div>
  <div class="film-detail"><h3 class="film-name"><a href="/${s.slug}" title="${s.title}">${s.title}</a></h3>
  <div class="fd-infor"><span class="fdi-item">TV</span></div></div></div>`;
const listing = shows => `<html><body><div class="film_list">${shows.map(card).join('')}</div></body></html>`;
const detail = s => `<html><body><div class="anisc-detail"><div class="film-description"><div class="text">A story about ${s.shown}.</div></div></div>
  <div class="anisc-info"><a href="/genre/fantasy" title="Fantasy">Fantasy</a></div></body></html>`;
const episodes = n => ({ status: true, html: Array.from({ length: n }, (_, i) =>
  `<a class="ep-item" data-id="${5000 + i}" data-number="${i + 1}" title="Episode ${i + 1}" href="#">${i + 1}</a>`).join('') });

const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const problems = [];
page.on('pageerror', e => problems.push(`uncaught: ${e.message.split('\n')[0]}`));

await page.route(/^https?:\/\/(?!localhost)/, r => r.abort('internetdisconnected'));
await page.route('**/api-hianime/**', route => {
  const url = new URL(route.request().url());
  const path = url.pathname.replace('/api-hianime', '');
  const html = body => route.fulfill({ status: 200, contentType: 'text/html', body });
  if (path === '/home') return html(listing(SHOWS));
  if (path === '/search') {
    const q = (url.searchParams.get('keyword') || '').toLowerCase();
    return html(listing(SHOWS.filter(s => s.shown.toLowerCase().includes(q))));
  }
  if (path.startsWith('/api/theme/episode/list/')) {
    const id = path.split('/').pop();
    const show = SHOWS.find(s => s.slug.endsWith(`-${id}`) || s.slug === id);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(episodes(show ? Math.min(show.eps, 30) : 0)) });
  }
  const show = SHOWS.find(s => path === `/${s.slug}`);
  if (show) return html(detail(show));
  if (path.startsWith('/genre')) return html(listing(SHOWS));
  return route.fulfill({ status: 404, body: '' });
});

// AniList knows Naruto, with one YouTube playlist and one service that opens outside the app.
await page.route('https://graphql.anilist.co/**', route => {
  const { query } = route.request().postDataJSON();
  const media = { id: 20, format: 'TV', title: { english: 'Naruto' }, coverImage: { large: 'x' }, genres: [], externalLinks: [
    { site: 'Crunchyroll', url: 'https://www.crunchyroll.com/x', type: 'STREAMING' },
    { site: 'YouTube', url: 'https://www.youtube.com/playlist?list=PLaaaaaaaaaaaaaaaa', type: 'STREAMING', notes: 'Muse Asia' }] };
  const data = query.includes('$search') ? { Page: { media: [media] } } : query.includes('externalLinks') ? { Media: media } : {};
  return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: JSON.stringify({ data }) });
});
// TMDB (asked only when the build has a key) knows one free service in every country, and Crunchyroll again.
let askedTmdb = false;
await page.route('https://api.themoviedb.org/**', route => {
  const { pathname } = new URL(route.request().url());
  const region = { link: 'https://www.themoviedb.org/tv/46260/watch', ads: [{ provider_name: 'Tubi TV' }], flatrate: [{ provider_name: 'Crunchyroll' }] };
  const body = pathname.startsWith('/3/search/') ? { results: [{ id: 46260, name: 'Naruto', genre_ids: [16] }] }
    : pathname.endsWith('/watch/providers') ? { results: { US: region, IN: region } } : { results: [] };
  if (pathname.endsWith('/watch/providers')) askedTmdb = true;
  return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
});
await page.route(/www\.youtube\.com\/embed\//, r => r.fulfill({ status: 200, contentType: 'text/html', body: '<body style="background:#222">YouTube player</body>' }));
await page.route(/www\.youtube\.com\/iframe_api/, r => r.fulfill({ status: 200, contentType: 'text/javascript', body: `
  window.YT = { Player: function (el, o) { this.getCurrentTime = () => 600; this.getDuration = () => 1400; this.getPlaylistIndex = () => 2; this.pauseVideo = () => {};
    this.loadPlaylist = p => { window.__ytLoaded = p; }; setTimeout(() => o.events.onReady({}), 0); } };
  window.onYouTubeIframeAPIReady();` }));

await mkdir('e2e-shots', { recursive: true });
const results = [];
async function step(name, fn) {
  const before = problems.length;
  try { await fn(); results.push(`ok    ${name}`); }
  catch (e) { problems.push(`${name}: ${e.message.split('\n')[0]}`); results.push(`FAIL  ${name}`); await page.screenshot({ path: `e2e-shots/fail-${results.length}.png` }).catch(() => {}); }
  if (problems.length > before) results[results.length - 1] += `  (+${problems.length - before} problems)`;
}
const visibleText = text => page.getByText(text, { exact: true }).locator('visible=true').first();
const tab = name => page.locator('nav[aria-label="Main"]').getByRole('button', { name }).click({ timeout: 8000 });

await step('first launch: skip the genre picker, Home lists the site titles', async () => {
  await page.goto(origin, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Skip' }).click({ timeout: 10000 });
  await page.getByText('Naruto', { exact: true }).first().waitFor({ timeout: 15000 });
  await page.screenshot({ path: 'e2e-shots/home.png' });
});

await step('Search finds a title and shows nothing for a miss', async () => {
  await tab('Search');
  const box = page.getByRole('searchbox').or(page.locator('input[type="search"], input[type="text"]')).first();
  await box.fill('bleach');
  await visibleText('Bleach').waitFor({ timeout: 10000 });
  await page.screenshot({ path: 'e2e-shots/search.png' });
  await box.fill('zzzzqq');
  await page.getByText('Results (0)').or(page.getByText(/no results|nothing found|no anime/i)).first().waitFor({ timeout: 10000 });
  assert.equal(await page.getByText('Bleach', { exact: true }).locator('visible=true').count(), 0);
});

await step('opening a title shows its description and episodes', async () => {
  const box = page.locator('input[type="search"], input[type="text"]').first();
  await box.fill('naruto');
  await visibleText('Naruto').click({ timeout: 10000 });
  await page.getByText(/a story about naruto/i).first().waitFor({ timeout: 10000 });
  await page.getByText('Episode 1', { exact: false }).first().waitFor({ timeout: 10000 });
  await page.screenshot({ path: 'e2e-shots/detail.png' });
});

await step('an official YouTube playlist plays in YouTube\'s player and resumes at its episode', async () => {
  const row = page.getByRole('region', { name: 'Watch officially' });
  assert.equal(await row.getByRole('link', { name: /Crunchyroll/ }).getAttribute('href'), 'https://www.crunchyroll.com/x');
  if (askedTmdb) {
    assert.equal(await row.getByRole('link', { name: /Tubi TV.*Free with ads/ }).getAttribute('href'), 'https://www.themoviedb.org/tv/46260/watch');
    assert.equal(await row.getByRole('link', { name: /Crunchyroll/ }).count(), 1);
  } else console.log('note  no TMDB key in this build: official services by country not checked');
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'e2e-shots/official.png' });
  for (let visit = 0; visit < 2; visit++) {
    await row.getByRole('button', { name: /YouTube/ }).click();
    await page.locator('.yt-player iframe[src*="list=PLaaaaaaaaaaaaaaaa"]').waitFor();
    if (visit === 1) await page.waitForFunction(() => window.__ytLoaded?.index === 2 && window.__ytLoaded?.startSeconds === 600);
    await page.waitForTimeout(700);
    await page.screenshot({ path: 'e2e-shots/youtube-player.png' });
    await page.getByRole('button', { name: 'Close player' }).click();
    await page.locator('.yt-player').waitFor({ state: 'detached' });
  }
});

await step('saving to My List shows it in Library and survives a reload', async () => {
  await page.getByRole('button', { name: 'Add to My List' }).click({ timeout: 8000 });
  await page.getByRole('button', { name: 'In My List' }).waitFor({ timeout: 5000 });
  await page.reload({ waitUntil: 'load' });
  await tab('Library');
  await page.getByText('My List', { exact: true }).locator('visible=true').first().click();
  await visibleText('Naruto').waitFor({ timeout: 10000 });
  await page.screenshot({ path: 'e2e-shots/my-list.png' });
});

await step('removing it from My List empties the list', async () => {
  await visibleText('Naruto').click();
  await page.getByRole('button', { name: 'In My List' }).click({ timeout: 8000 });
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByText('Naruto', { exact: true }).locator('visible=true').waitFor({ state: 'detached', timeout: 8000 });
});

console.log(results.join('\n'));
if (problems.length) console.log('\nProblems:\n' + [...new Set(problems)].map(p => `  - ${p}`).join('\n'));
await browser.close();
server.close();
process.exit(problems.length ? 1 : 0);
