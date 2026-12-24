// Discord webhook transport. No bot token, no interaction endpoints.

export function webhookUrl() {
  const url = process.env.DISCORD_WEBHOOK_URL?.trim();
  if (!url) throw new Error('DISCORD_WEBHOOK_URL is missing');
  return url;
}

export async function postWebhook(payload, { request = fetch, url = webhookUrl(), attempts = 3, method = 'POST' } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    let response;
    try {
      response = await request(url, {
        method, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000),
      });
    } catch {
      // Never propagate a fetch exception containing the credential-bearing webhook URL.
      throw new Error('Discord webhook request failed');
    }
    if (response.status === 429 && attempt < attempts) {
      const limit = await response.json().catch(() => ({}));
      const wait = Math.min(Math.max(Number(limit.retry_after) || 1, 0.1), 10) * 1000;
      await new Promise(resolve => setTimeout(resolve, wait));
      continue;
    }
    if (!response.ok) throw new Error(`Discord webhook failed (HTTP ${response.status})`);
    if (response.status === 204) return null;
    return response.json().catch(() => null);
  }
}

function bareWebhook(url) {
  return url.replace(/\?.*$/, '');
}

export async function sendDiscord(payload, options = {}) {
  const base = options.url || webhookUrl();
  // wait=true makes Discord return the created message so it can be edited later.
  const url = base.includes('?') ? `${base}&wait=true` : `${base}?wait=true`;
  return postWebhook({ allowed_mentions: { parse: [] }, ...payload }, { ...options, url });
}

export async function editDiscord(messageId, payload, options = {}) {
  const base = bareWebhook(options.url || webhookUrl());
  return postWebhook({ allowed_mentions: { parse: [] }, ...payload }, { ...options, url: `${base}/messages/${messageId}`, method: 'PATCH' });
}
