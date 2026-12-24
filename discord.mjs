// Discord webhook transport. No bot token, no interaction endpoints.

export function webhookUrl() {
  const url = process.env.DISCORD_WEBHOOK_URL?.trim();
  if (!url) throw new Error('DISCORD_WEBHOOK_URL is missing');
  return url;
}

export async function postWebhook(payload, { request = fetch, url = webhookUrl(), attempts = 3 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    let response;
    try {
      response = await request(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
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

export function sendDiscord(payload, options = {}) {
  return postWebhook({ allowed_mentions: { parse: [] }, ...payload }, options);
}
