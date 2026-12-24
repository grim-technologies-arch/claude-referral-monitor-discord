import { readFile, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { codeHash, extractPasses, isFresh, MAX_PASS_AGE_MS, parseDirectory, parseFeed } from './parsers.mjs';
import { scanXSearch } from './x-search.mjs';
import { scanRedditSearch } from './reddit-search.mjs';
import { createRedditFeeds } from './reddit-feeds.mjs';
import { createBudgetedRequest } from './credit-budget.mjs';
import { editDiscord, sendDiscord } from './discord.mjs';
import { alertPayload, MAX_CONTENT, noticePayload, passEmbed, testEmbed } from './discord-ui.mjs';
import { checkReferral, JINA_ENDPOINT, jinaHeaders } from './referral-check.mjs';

try { process.loadEnvFile?.(fileURLToPath(new URL('./.env', import.meta.url))); } catch { /* .env is optional */ }

const statePath = new URL('./state.json', import.meta.url);
const state = JSON.parse(await readFile(statePath, 'utf8'));
state.sourceBackoff ??= {};
state.messages ??= {};
const now = Date.now();
const today = new Date(now).toISOString().slice(0, 10);
const dryRun = process.argv.includes('--dry-run');
const testDelivery = process.argv.includes('--test-delivery');
const intervalMinutes = Number(process.env.SCAN_INTERVAL_MINUTES) || 5;
if (state.paused) {
  console.log('Monitoring is paused in state.json. No source requests made.');
  process.exit(0);
}
if (!testDelivery && state.lastScanAt && now - Date.parse(state.lastScanAt) < (intervalMinutes - 2) * 60_000) {
  console.log(`Next scan is not due yet (${intervalMinutes}-minute interval).`);
  process.exit(0);
}
let nextXCheckpoint;
let nextRedditCheckpoint;
let publicSearchQuotaLow = false;
const budgetedRequest = createBudgetedRequest(state, now);
// Paid keyword searches run at most every 15 minutes so the free monthly credits last.
const KEYWORD_SEARCH_GAP_MS = 14 * 60_000;
function keywordSearchDue(name) {
  state.keywordSearchAt ??= {};
  const last = Date.parse(state.keywordSearchAt[name]);
  if (Number.isFinite(last) && now - last < KEYWORD_SEARCH_GAP_MS) return false;
  state.keywordSearchAt[name] = new Date(now).toISOString();
  return true;
}
// Reddit blocks anonymous feed requests from cloud servers; a personal feed token is accepted.
function redditFeed(url) {
  const { REDDIT_FEED_TOKEN: feed, REDDIT_USERNAME: user } = process.env;
  if (!feed || !user) return url;
  const signed = new URL(url);
  signed.searchParams.set('feed', feed);
  signed.searchParams.set('user', user);
  return signed.toString();
}
const userAgent = 'ClaudeReferralMonitor/1.0 (+https://github.com/mosesfawole/claude-referral-monitor)';
// Vercel's security checkpoint rejects the bot user agent on the guest-pass directory; a browser-like request passes.
const browserHeaders = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

async function fetchPublic(url, extraHeaders = {}) {
  const response = await fetch(url, {
    headers: { 'User-Agent': userAgent, Accept: 'application/rss+xml, application/json, text/html;q=0.9', ...extraHeaders },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`);
    error.status = response.status;
    const retryAfter = response.headers.get('retry-after');
    if (retryAfter) {
      error.retryAt = /^\d+$/.test(retryAfter) ? Date.now() + Number(retryAfter) * 1000 : Date.parse(retryAfter);
    }
    throw error;
  }
  return { body: await response.text(), date: Date.parse(response.headers.get('date')) || now };
}

async function fetchFeedViaJina(url) {
  const response = await fetch(`${JINA_ENDPOINT}${url}`, {
    headers: jinaHeaders({ 'X-Return-Format': 'html' }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) {
    const error = new Error(`Feed bridge returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const outer = await response.json().catch(() => null);
  const body = typeof outer?.data?.html === 'string' ? outer.data.html : null;
  if (!body) throw new Error('Feed bridge returned no feed');
  return body;
}

async function scanFeed(url, headers = {}, bridge = false) {
  try {
    const response = await fetchPublic(url, headers);
    return parseFeed(response.body, now);
  } catch (error) {
    if (!bridge) throw error;
    // Cloudflare blocks GitHub Actions for Linux.do; r.jina.ai reads the feed from its own IPs.
    return parseFeed(await fetchFeedViaJina(url), now);
  }
}

const scanCommunities = createRedditFeeds({ scanFeed });

async function scanXKeywords() {
  if (!keywordSearchDue('x')) return [];
  try {
    const result = await scanXSearch(process.env.WEIR_API_KEY, state.xSearch, now, budgetedRequest);
    nextXCheckpoint = result.checkpoint;
    return result.passes;
  } catch (error) {
    publicSearchQuotaLow ||= Boolean(error.freeQuotaExhausted);
    throw error;
  }
}

async function scanRedditKeywords() {
  if (!keywordSearchDue('reddit')) return [];
  try {
    const result = await scanRedditSearch(process.env.WEIR_API_KEY, state.redditSearch, now, budgetedRequest);
    nextRedditCheckpoint = result.checkpoint;
    return result.passes;
  } catch (error) {
    publicSearchQuotaLow ||= Boolean(error.freeQuotaExhausted);
    throw error;
  }
}

// Reddit search RSS works from cloud runners with the personal feed token, without Weir credits.
// Weir's Reddit endpoint is used only when the token is absent or the RSS search fails.
async function scanRedditSearchRss() {
  const { REDDIT_FEED_TOKEN: feed, REDDIT_USERNAME: user } = process.env;
  if (feed && user) {
    try {
      return await scanFeed(redditFeed('https://www.reddit.com/search.rss?q=claude.ai%2Freferral&sort=new&t=hour&limit=100'));
    } catch (error) {
      console.log(`  Reddit search RSS failed (${error.message})`);
      if (!process.env.WEIR_API_KEY) throw error;
    }
  }
  return scanRedditKeywords();
}

async function scanSource(source) {
  const retryAt = state.sourceBackoff[source.name];
  if (retryAt && Date.parse(retryAt) > now) {
    throw new Error(`Backing off until ${retryAt}`);
  }
  try {
    const passes = await source.scan();
    delete state.sourceBackoff[source.name];
    return passes;
  } catch (error) {
    if ([429, 403, 404, 503].includes(error.status)) {
      const defaultDelay = error.status === 403 ? 6 * 3_600_000 : 30 * 60_000;
      const retryTime = Math.max(error.retryAt || 0, now + defaultDelay);
      state.sourceBackoff[source.name] = new Date(retryTime).toISOString();
    }
    throw error;
  }
}

async function scanHackerNews() {
  const endpoint = new URL('https://hn.algolia.com/api/v1/search_by_date');
  endpoint.searchParams.set('query', 'claude.ai/referral/');
  endpoint.searchParams.set('hitsPerPage', '100');
  endpoint.searchParams.set('numericFilters', `created_at_i>${Math.ceil((now - MAX_PASS_AGE_MS) / 1000) - 1}`);
  const response = await fetchPublic(endpoint);
  const data = JSON.parse(response.body);
  if (!Array.isArray(data.hits)) throw new Error('Search response missing hits');
  return data.hits.flatMap(hit => extractPasses(
    hit.comment_text || hit.story_text || '',
    `https://news.ycombinator.com/item?id=${hit.objectID}`,
    new Date(hit.created_at),
    now,
  ));
}

async function saveState() {
  if (dryRun) return;
  const temporary = new URL('./state.json.tmp', import.meta.url);
  await writeFile(temporary, JSON.stringify(state, null, 2) + '\n');
  await rename(temporary, statePath);
}

async function discord(text) {
  return sendDiscord({ content: text.slice(0, MAX_CONTENT) });
}

const RECHECK_WINDOW_MS = 60 * 60_000;
const MAX_RECHECKS_PER_SCAN = 8;

// Re-checks recently delivered passes. A link claimed after posting gets struck through in its alert.
async function refreshDelivered() {
  if (dryRun || state.paused) return;
  const pending = [];
  for (const record of Object.values(state.messages)) {
    if (Date.parse(record.sentAt) < now - RECHECK_WINDOW_MS) continue;
    for (const pass of record.passes) {
      if (!pass.claimed && pass.code) pending.push(pass);
    }
  }
  const checks = await Promise.all(pending.slice(0, MAX_RECHECKS_PER_SCAN).map(pass => checkReferral(pass.code)));
  checks.forEach((result, index) => {
    if (!result.known || result.valid) return;
    const pass = pending[index];
    pass.claimed = true;
    pass.claimedAt = new Date().toISOString();
    console.log(`Redeemed after posting: ${pass.code}`);
  });
  for (const [id, record] of Object.entries(state.messages)) {
    if (Date.parse(record.sentAt) < now - 24 * 60 * 60_000) { delete state.messages[id]; continue; }
    if (!record.passes.some(pass => pass.claimed && !pass.struck)) continue;
    try {
      await editDiscord(id, passEmbed(record.passes, Date.now()));
      for (const pass of record.passes) if (pass.claimed) pass.struck = true;
      console.log(`Updated alert ${id}: struck through claimed link(s)`);
    } catch (error) {
      console.log(`Could not update alert ${id} (${error.message})`);
    }
  }
}

const sources = [
  { name: 'Guest pass directory', scan: async () => {
    const response = await fetchPublic('https://claudecoworkcourse.com/claude-guest-passes', browserHeaders);
    return parseDirectory(response.body, response.date, now);
  } },
  { name: 'NodeLoc', scan: () => scanFeed('https://www.nodeloc.com/latest.rss') },
  { name: 'Linux.do', scan: () => scanFeed('https://linux.do/latest.rss', browserHeaders, true) },
  { name: 'Hacker News', scan: scanHackerNews },
  { name: 'X public keyword search', scan: scanXKeywords },
  { name: 'Reddit public keyword search', scan: scanRedditSearchRss },
  { name: 'Reddit posts', scan: () => scanCommunities(['ClaudeAI', 'ClaudeCode', 'claude', 'Claudeopus', 'Referrallinks'], name => redditFeed(`https://www.reddit.com/r/${name}/new/.rss?limit=100`)) },
  { name: 'Reddit comments', scan: () => scanCommunities(['ClaudeAI', 'ClaudeCode', 'claude', 'Claudeopus'], name => redditFeed(`https://www.reddit.com/r/${name}/comments/.rss?limit=100`)) },
];

const results = await Promise.allSettled(sources.map(scanSource));
const candidates = new Map();
const successful = [];
const failed = [];
results.forEach((result, index) => {
  const name = sources[index].name;
  if (result.status === 'fulfilled') {
    successful.push(name);
    for (const pass of result.value) {
      const hash = codeHash(pass.code);
      const existing = candidates.get(hash);
      if (!existing || pass.published < existing.published) candidates.set(hash, pass);
    }
    console.log(`${name}: OK, ${result.value.length} recent links`);
  } else {
    failed.push(name);
    console.log(`${name}: unavailable (${result.reason.message})`);
  }
});

state.lastCheckDay = today;
state.lastScanAt = new Date(now).toISOString();
state.sources = { available: successful, unavailable: failed };

try {
  if (publicSearchQuotaLow && !dryRun && state.quotaNoticeMonth !== today.slice(0, 7)) {
    await discord('Public search is nearing its free monthly credit limit. Some keyword searches are paused until credits reset. Other sources continue.');
    state.quotaNoticeMonth = today.slice(0, 7);
  }
  if (!successful.length) {
    if (!dryRun && state.outageAlertDay !== today) {
      await discord('Claude referral monitor could not read any public sources. Check the GitHub Actions run for details. The next scheduled run will retry.');
      state.outageAlertDay = today;
    }
    throw new Error('All public sources are unavailable');
  }

  await refreshDelivered();

  const fresh = state.paused ? [] : [...candidates]
    .filter(([hash]) => !state.seen[hash])
    .sort(([, a], [, b]) => b.published.localeCompare(a.published));
  let freshCount = 0;
  for (let offset = 0; offset < fresh.length; offset += 5) {
    const sendTime = Date.now();
    const batch = fresh.slice(offset, offset + 5).filter(([, pass]) => isFresh(new Date(pass.published), sendTime));
    if (!batch.length) break;
    if (dryRun) {
      freshCount += batch.length;
      console.log(`Would send one alert containing ${batch.length} fresh passes`);
      continue;
    }
    // Check each link before alerting; links already redeemed are remembered and never posted.
    const checks = await Promise.all(batch.map(([, pass]) => checkReferral(pass.code)));
    const live = [];
    batch.forEach(([hash, pass], index) => {
      if (checks[index].known && !checks[index].valid) {
        state.seen[hash] = new Date().toISOString();
        console.log(`Skipped already-redeemed pass ${pass.code}`);
      } else {
        live.push([hash, pass]);
      }
    });
    if (!live.length) { await saveState(); continue; }
    freshCount += live.length;
    const passes = live.map(([hash, pass]) => ({ ...pass, hash: hash.slice(0, 32) }));
    const message = await sendDiscord(alertPayload(passes, sendTime));
    live.forEach(([hash]) => { state.seen[hash] = new Date().toISOString(); });
    if (message?.id) {
      state.messages[message.id] = {
        sentAt: new Date(sendTime).toISOString(),
        passes: passes.map(pass => ({
          hash: pass.hash, code: pass.code, url: pass.url, source: pass.source,
          published: pass.published, claimed: false, struck: false,
        })),
      };
    }
    await saveState();
  }
  if (nextXCheckpoint) state.xSearch = nextXCheckpoint;
  if (nextRedditCheckpoint) state.redditSearch = nextRedditCheckpoint;

  if (testDelivery && !dryRun) {
    await sendDiscord(testEmbed(successful, failed));
    console.log('Cloud Discord test delivered successfully');
  }

  console.log(`Scan complete: ${successful.length}/${sources.length} sources readable, ${freshCount} new links`);
} finally {
  await saveState();
}
