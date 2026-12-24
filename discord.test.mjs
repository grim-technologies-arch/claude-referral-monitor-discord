import test from 'node:test';
import assert from 'node:assert/strict';
import { editDiscord, sendDiscord, postWebhook } from './discord.mjs';
import { alertPayload, MAX_CONTENT, MAX_DESCRIPTION, age, escapeMarkdown, passEmbed, safeLink, testEmbed } from './discord-ui.mjs';

const sample = index => ({
  hash: String(index).repeat(32),
  url: `https://claude.ai/referral/passCode${index}`,
  source: 'https://x.com/user/status/1',
  published: new Date(Date.now() - (index + 1) * 60_000).toISOString(),
});

test('alert embed carries title, markdown links, and stays inside Discord limits', () => {
  const passes = [0, 1].map(sample);
  const payload = passEmbed(passes);
  const embed = payload.embeds[0];
  assert.equal(embed.title, '🎟 2 fresh Claude Pro passes');
  assert.ok(embed.description.length <= MAX_DESCRIPTION);
  assert.match(embed.description, /\nhttps:\/\/claude\.ai\/referral\/passCode0 · \[Source\]\(https:\/\/x\.com\/user\/status\/1\)/);
  assert.ok(!embed.description.includes('[Open pass'));
  assert.equal(payload.allowed_mentions, undefined);
});

test('source names are escaped and only http links are accepted', () => {
  assert.equal(escapeMarkdown('<script>@everyone</script>'), '<script\\>@everyone</script\\>');
  assert.equal(safeLink('javascript:alert(1)'), null);
  assert.equal(safeLink('https://example.com/a)b'), 'https://example.com/a%29b');
  assert.equal(safeLink('not a url'), null);
});

test('ages read in seconds, minutes, and hours', () => {
  const now = Date.parse('2026-12-25T10:00:00Z');
  assert.equal(age(new Date(now - 25_000).toISOString(), now), '25 sec ago');
  assert.equal(age(new Date(now - 5 * 60_000).toISOString(), now), '5 min ago');
  assert.equal(age(new Date(now - 2 * 3_600_000).toISOString(), now), '2 hr ago');
  assert.equal(age(new Date(now - 30 * 3_600_000).toISOString(), now), '1 day ago');
});

test('test-delivery embed lists readable and unavailable sources', () => {
  const embed = testEmbed(['Hacker News', '<X>'], ['Reddit posts']).embeds[0];
  assert.match(embed.description, /Sources readable:\*\* Hacker News, <X\\>/);
  assert.match(embed.description, /Temporarily unavailable:\*\* Reddit posts/);
  assert.ok(embed.description.length <= MAX_DESCRIPTION);
});

test('sendDiscord posts JSON with mentions disabled to the configured webhook', async () => {
  let seen;
  const request = async (url, init) => {
    seen = { url, method: init.method, headers: init.headers, body: JSON.parse(init.body) };
    return new Response(null, { status: 204 });
  };
  await postWebhook({ allowed_mentions: { parse: [] }, content: 'hello' }, { request, url: 'https://discord.com/api/webhooks/1/token' });
  assert.equal(seen.url, 'https://discord.com/api/webhooks/1/token');
  assert.equal(seen.method, 'POST');
  assert.deepEqual(seen.body, { allowed_mentions: { parse: [] }, content: 'hello' });
  await assert.rejects(postWebhook({ content: 'x' }, { request: async () => { throw new TypeError('boom'); }, url: 'https://discord.com/api/webhooks/1/token' }), /Discord webhook request failed/);
});

test('sendDiscord refuses a missing webhook URL and surfaces HTTP failures', async () => {
  const previous = process.env.DISCORD_WEBHOOK_URL;
  delete process.env.DISCORD_WEBHOOK_URL;
  await assert.rejects(sendDiscord({ content: 'x' }, { request: async () => new Response(null, { status: 204 }) }), /DISCORD_WEBHOOK_URL is missing/);
  process.env.DISCORD_WEBHOOK_URL = previous || 'https://discord.com/api/webhooks/1/token';
  await assert.rejects(sendDiscord({ content: 'x' }, { request: async () => new Response('', { status: 500 }) }), /HTTP 500/);
  if (previous === undefined) delete process.env.DISCORD_WEBHOOK_URL;
  else process.env.DISCORD_WEBHOOK_URL = previous;
});

test('alert payload pings everyone and only alerts allow the mention', async () => {
  const payload = alertPayload([sample(0)]);
  assert.equal(payload.content, '@everyone');
  assert.deepEqual(payload.allowed_mentions, { parse: ['everyone'] });
  assert.equal(payload.embeds.length, 1);
  assert.equal(testEmbed().allowed_mentions, undefined);
  const previous = process.env.DISCORD_WEBHOOK_URL;
  process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/1/token';
  const seen = [];
  const request = async (url, init) => {
    seen.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: '1' }), { status: 200 });
  };
  await sendDiscord(alertPayload([sample(0)]), { request });
  assert.equal(seen[0].content, '@everyone');
  assert.deepEqual(seen[0].allowed_mentions, { parse: ['everyone'] });
  await sendDiscord(testEmbed(), { request });
  assert.deepEqual(seen[1].allowed_mentions, { parse: [] });
  if (previous === undefined) delete process.env.DISCORD_WEBHOOK_URL;
  else process.env.DISCORD_WEBHOOK_URL = previous;
});

test('sendDiscord asks for the created message and editDiscord patches it', async () => {
  const previous = process.env.DISCORD_WEBHOOK_URL;
  process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/1/token';
  const seen = [];
  const request = async (url, init) => {
    seen.push({ url, method: init.method, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ id: '999' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const sent = await sendDiscord({ content: 'hi' }, { request });
  assert.equal(sent.id, '999');
  assert.equal(seen[0].url, 'https://discord.com/api/webhooks/1/token?wait=true');
  await editDiscord('999', { content: 'edited' }, { request });
  assert.equal(seen[1].url, 'https://discord.com/api/webhooks/1/token/messages/999');
  assert.equal(seen[1].method, 'PATCH');
  assert.deepEqual(seen[1].body.allowed_mentions, { parse: [] });
  if (previous === undefined) delete process.env.DISCORD_WEBHOOK_URL;
  else process.env.DISCORD_WEBHOOK_URL = previous;
});

test('claimed passes strike through the referral link and keep the source link', () => {
  const pass = { ...sample(0), claimed: true };
  const embed = passEmbed([pass]).embeds[0];
  assert.match(embed.description, /~~https:\/\/claude\.ai\/referral\/passCode0~~ · \[Source\]/);
  const live = passEmbed([sample(0)]).embeds[0];
  assert.ok(!live.description.includes('~~'));
});

test('long content is bounded before the webhook sends it', () => {
  assert.equal(typeof MAX_CONTENT, 'number');
  assert.equal(MAX_CONTENT, 2000);
  assert.equal(MAX_DESCRIPTION, 4096);
});
