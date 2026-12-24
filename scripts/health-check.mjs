// health-check.mjs - Live check that the streaming site still works end to end, run daily by
// .github/workflows/health-check.yml.   Run: node scripts/health-check.mjs
//
// It walks the same steps the app does for an episode: the site's home page -> a title's episode
// list -> the episode's servers -> a server's player page -> the stream's playlist. The run fails
// (and GitHub mails the repository owner) when a step breaks; when the site has only moved,
// editing "host" in site-config.json fixes every installed app without a release.
import { readFileSync, appendFileSync } from 'node:fs';

const host = JSON.parse(readFileSync(new URL('../site-config.json', import.meta.url), 'utf8')).host;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const steps = [];

async function get(url, referer, extra = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: referer, ...extra }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) {
    const error = new Error(`HTTP ${res.status} for ${new URL(url).hostname}`);
    error.status = res.status;
    throw error;
  }
  return res.text();
}

async function step(name, run) {
  try {
    const detail = await run();
    steps.push({ name, ok: true, detail });
    console.log(`OK   ${name}: ${detail}`);
    return true;
  } catch (e) {
    steps.push({ name, ok: false, detail: e instanceof Error ? e.message : String(e) });
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`);
    return false;
  }
}

function decodePayload(html) {
  const m = html.match(/window\.__P\s*=\s*"([^"]+)"/);
  if (!m) return null;
  const raw = Buffer.from(m[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  const key = Buffer.from('otaku-embed-v1');
  return JSON.parse(Buffer.from(raw.map((b, i) => b ^ key[i % key.length])).toString('utf8'));
}

let titleIds = [];
let episodeId = '';
let embeds = [];

const ok =
  (await step('home page', async () => {
    try {
      const html = await get(`${host}/home`, `${host}/`);
      titleIds = [...new Set([...html.matchAll(/data-id="(\d+)"/g)].map(m => m[1]))];
      if (titleIds.length < 5) throw new Error(`only ${titleIds.length} titles found on ${new URL(host).hostname}`);
      return `${titleIds.length} titles on ${new URL(host).hostname}`;
    } catch (e) {
      if (e.status) {
        throw new Error(`site unreachable (HTTP ${e.status})`);
      }
      throw new Error(`site unreachable: ${e.message}`);
    }
  })) &&
  (await step('episode list', async () => {
    for (const id of titleIds.slice(0, 6)) {
      try {
        const html = JSON.parse(await get(`${host}/api/theme/episode/list/${id}`, `${host}/`)).html ?? '';
        const ids = [...html.matchAll(/data-id="(\d+)"/g)].map(m => m[1]);
        if (ids.length) { episodeId = ids[0]; return `title ${id}: ${ids.length} episodes`; }
      } catch {
        // try next
      }
    }
    throw new Error('no title returned an episode list');
  })) &&
  (await step('episode servers', async () => {
    const html = JSON.parse(await get(`${host}/api/theme/episode/servers?episodeId=${episodeId}`, `${host}/`)).html ?? '';
    for (const tag of html.match(/<[^>]*\bdata-hash\s*=\s*["'][^"']*["'][^>]*>/g) ?? []) {
      const hash = tag.match(/data-hash\s*=\s*["']([^"']*)/)?.[1];
      const type = tag.match(/data-type\s*=\s*["']([^"']*)/)?.[1] ?? '?';
      const url = hash ? Buffer.from(hash, 'base64').toString('utf8').trim() : '';
      if (/^https?:\/\//.test(url)) embeds.push({ type, url });
    }
    if (!embeds.length) throw new Error(`no servers for episode ${episodeId}`);
    return `${embeds.length} servers (${[...new Set(embeds.map(e => e.type))].join(', ')})`;
  })) &&
  (await step('stream', async () => {
    const failures = [];
    let hasEncrypted = false;
    let has403 = false;

    for (const { type, url } of embeds) {
      const serverHostname = new URL(url).hostname;
      try {
        let html;
        try {
          html = await get(url, `${host}/`);
        } catch (err) {
          if (err.status === 403) {
            has403 = true;
          }
          throw err;
        }
        const origin = new URL(url).origin;
        const payload = decodePayload(html);
        let src = payload?.src;
        let backupSrc = payload?.backup_src;

        if (!src && backupSrc) {
          src = backupSrc;
        }

        if (!src) {
          const id = html.match(/data-id="(\d+)"/i)?.[1];
          if (!id) {
            if (payload && (payload.enc || payload.encrypted)) {
              hasEncrypted = true;
              throw new Error('encrypted source');
            }
            throw new Error('player page has neither an inline payload nor a data-id');
          }
          let sources;
          try {
            sources = JSON.parse(await get(`${origin}/stream/getSourcesNew?id=${id}`, url, { 'X-Requested-With': 'XMLHttpRequest' }));
          } catch (err) {
            if (err.status === 403) {
              has403 = true;
            }
            throw err;
          }
          src = sources.sources?.[0]?.file || sources.backup_src;
          if (!src) {
            if (sources.enc) {
              hasEncrypted = true;
              throw new Error('encrypted source');
            }
            throw new Error('no sources');
          }
        }

        // Try src, fallback to backupSrc if src fails with 403 or error
        let playlist;
        try {
          playlist = await get(src, `${origin}/`);
        } catch (err) {
          if (err.status === 403) {
            has403 = true;
          }
          if (backupSrc && backupSrc !== src) {
            playlist = await get(backupSrc, `${origin}/`);
          } else {
            throw err;
          }
        }

        if (!playlist.trimStart().startsWith('#EXTM3U')) throw new Error('the stream address did not return a playlist');
        return `${type} stream plays from ${serverHostname}`;
      } catch (e) {
        failures.push(`${serverHostname}: ${e instanceof Error ? e.message : e}`);
      }
    }

    let summaryTag = 'site unreachable';
    if (has403) {
      summaryTag = 'CDN blocked (403)';
    } else if (hasEncrypted) {
      summaryTag = 'encrypted source';
    }
    throw new Error(`no server gave a playable stream (${summaryTag}) — details: ${failures.join('; ')})`);
  }));

if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## AniStream site check (${new URL(host).hostname})\n\n| | Step | Result |\n|---|---|---|\n${steps.map(s => `| ${s.ok ? '✅' : '❌'} | ${s.name} | ${s.detail} |`).join('\n')}\n`);
}
process.exit(ok ? 0 : 1);
