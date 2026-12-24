// smoke.mjs - Walks the built web app in a headless browser and fails on any crash.
//
//   npm run build
//   npm i --no-save playwright-core
//   CHROME_PATH=/path/to/chrome node scripts/smoke.mjs
//
// Every network request is blocked, so this checks the hard case: the app must start, show a clear
// "can't reach the site" state with a way to retry, and every tab must still render. It exits
// non-zero when the page throws an uncaught error or a screen renders nothing. Screenshots land in
// ./smoke-shots.
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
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

const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const problems = [];
page.on('pageerror', e => problems.push(`uncaught: ${e.message.split('\n')[0]}`));
await page.route(/^https?:\/\/(?!localhost)/, r => r.abort('internetdisconnected'));
await mkdir('smoke-shots', { recursive: true });

const results = [];
async function step(name, fn) {
  const before = problems.length;
  try { await fn(); await page.waitForTimeout(800); results.push(`ok    ${name}`); }
  catch (e) { problems.push(`${name}: ${e.message.split('\n')[0]}`); results.push(`FAIL  ${name}`); }
  if (problems.length > before) results[results.length - 1] += `  (+${problems.length - before} problems)`;
}
const visibleText = async () => (await page.evaluate(() => document.body.innerText)).trim().length;

await step('home shows a clear offline state with Try again', async () => {
  await page.goto(origin, { waitUntil: 'load' });
  await page.getByText(/try again/i).first().waitFor({ timeout: 15000 });
  await page.screenshot({ path: 'smoke-shots/home.png' });
});
// First launch asks for favourite genres in a modal that (correctly) blocks the dock until answered.
await step('first-run genre picker can be skipped', async () => {
  await page.getByRole('button', { name: 'Skip' }).click({ timeout: 8000 });
  await page.getByText(/welcome to anistream/i).waitFor({ state: 'detached', timeout: 5000 });
});
for (const tab of ['Search', 'Library', 'Settings', 'Home']) {
  await step(`tab ${tab}`, async () => {
    await page.getByText(tab, { exact: true }).last().click({ timeout: 8000 });
    await page.waitForTimeout(1200);
    if ((await visibleText()) < 20) throw new Error('screen is blank');
    await page.screenshot({ path: `smoke-shots/${tab.toLowerCase()}.png` });
  });
}

// Offline, a bar floats over every screen: each control must still be able to scroll clear of it.
const expectClearOfOfflineBar = async (where, root) => {
  await page.locator('.offline-bar').waitFor();
  const covered = await page.evaluate(sel => [...document.querySelectorAll(`${sel} :is(button, a, input, [role="tab"])`)].filter(el => {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const own = el.getBoundingClientRect();
    const bar = document.querySelector('.offline-bar').getBoundingClientRect();
    if (!own.width || own.bottom <= bar.top || own.top >= bar.bottom) return false;
    // Still under it where "nearest" left it: scroll on, as a finger would.
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    return el.getBoundingClientRect().bottom > bar.top && el.getBoundingClientRect().top < bar.bottom;
  }).map(el => (el.getAttribute('aria-label') || el.innerText || el.tagName).slice(0, 40)), root);
  if (covered.length) throw new Error(`${where}: under the offline bar: ${covered.join(', ')}`);
};
await step('offline: the bar covers no control on any tab', async () => {
  await ctx.setOffline(true);
  for (const tab of ['Search', 'Library', 'Settings', 'Home']) {
    await page.getByText(tab, { exact: true }).last().click({ timeout: 8000 });
    await page.waitForTimeout(700);
    await expectClearOfOfflineBar(tab, '.tab-pane[data-active="true"]');
    await page.screenshot({ path: `smoke-shots/offline-${tab.toLowerCase()}.png` });
  }
  await ctx.setOffline(false);
});

console.log(results.join('\n'));
if (problems.length) console.log('\nProblems:\n' + [...new Set(problems)].map(p => `  - ${p}`).join('\n'));
await browser.close();
server.close();
process.exit(problems.length ? 1 : 0);
