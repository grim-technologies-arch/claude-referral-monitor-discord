// Checks whether a claude.ai referral code is still valid.
// claude.ai sits behind Cloudflare bot management, so the JSON endpoint is reached through r.jina.ai.
// A failed check is "unknown": callers should post the link anyway and never silence a pass on uncertainty.

export const JINA_ENDPOINT = 'https://r.jina.ai/';
export const REFERRAL_API = 'https://claude.ai/api/referral/code/';

export function referralCodeFromUrl(url) {
  const match = String(url).match(/claude\.ai\/referral\/([A-Za-z0-9_-]{4,64})/);
  return match ? match[1] : null;
}

export function jinaHeaders(extra = {}) {
  const key = process.env.JINA_API_KEY?.trim();
  return {
    Accept: 'application/json',
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
    ...extra,
  };
}

export function parseReferralCheck(body) {
  let content = body;
  try {
    const outer = JSON.parse(body);
    if (outer && typeof outer === 'object' && 'code' in outer && outer.code !== 200 && !('is_valid' in outer)) return { known: false };
    if (typeof outer?.data?.content === 'string') content = outer.data.content;
  } catch { /* body is the raw endpoint response */ }
  if (/Performing security verification|Just a moment/i.test(content)) return { known: false };
  try {
    const data = JSON.parse(content);
    if (typeof data?.is_valid !== 'boolean') return { known: false };
    return { known: true, valid: data.is_valid };
  } catch {
    return { known: false };
  }
}

export async function checkReferral(code, { request = fetch } = {}) {
  if (!code) return { known: false };
  let response;
  try {
    response = await request(`${JINA_ENDPOINT}${REFERRAL_API}${encodeURIComponent(code)}`, {
      headers: jinaHeaders(), signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { known: false };
  }
  if (!response.ok) return { known: false };
  return parseReferralCheck(await response.text());
}
