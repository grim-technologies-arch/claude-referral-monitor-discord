// Discord payload builders. Webhook messages take embeds and markdown links, not buttons.

export const COLORS = { alert: 0xd97757, notice: 0x5865f2 };
export const MAX_DESCRIPTION = 4096;
export const MAX_CONTENT = 2000;

export function escapeMarkdown(value) {
  return String(value).replace(/([\\`*_~|>\[\]()])/g, '\\$1');
}

export function safeLink(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.href.replaceAll('(', '%28').replaceAll(')', '%29');
  } catch { return null; }
}

export function sourceName(url) {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    if (['x.com', 'twitter.com'].includes(host)) return 'X';
    if (host === 'reddit.com') return 'Reddit';
    if (host === 'nodeloc.com') return 'NodeLoc';
    if (host === 'news.ycombinator.com') return 'Hacker News';
    return host === 'claudecoworkcourse.com' ? 'Guest-pass directory' : host;
  } catch { return 'Public post'; }
}

export function age(date, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(date)) / 1_000));
  if (!Number.isFinite(seconds)) return 'Time unavailable';
  if (seconds < 60) return `${seconds} sec ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} hr ago` : `${Math.floor(hours / 24)} day ago`;
}

function passLine(pass, index, total, now) {
  const links = [];
  const open = safeLink(pass.url);
  const source = safeLink(pass.source);
  // Discord autolinks bare URLs, so show the referral link itself for one-click claiming.
  // A redeemed link is wrapped in Discord strikethrough so it reads as crossed out.
  if (open) links.push(pass.claimed ? `~~${open}~~` : open);
  if (source) links.push(`[Source](${source})`);
  const label = total > 1 ? `**${index + 1}.** ` : '';
  const line = `${label}**${escapeMarkdown(sourceName(pass.source))}** · ${age(pass.published, now)}`;
  return links.length ? `${line}\n${links.join(' · ')}` : line;
}

export function passEmbed(passes, now = Date.now()) {
  const title = passes.length === 1 ? 'A fresh Claude Pro pass' : `${passes.length} fresh Claude Pro passes`;
  const description = passes.map((pass, index) => passLine(pass, index, passes.length, now)).join('\n\n');
  return {
    embeds: [{
      title: `🎟 ${title}`,
      description: description.slice(0, MAX_DESCRIPTION),
      color: COLORS.alert,
      footer: { text: '7-day trial · Availability unverified · Claimed fast' },
    }],
  };
}

// Alert messages ping the channel. test/notice/edit payloads keep mentions off via sendDiscord's default.
export function alertPayload(passes, now = Date.now()) {
  return { content: '@everyone', allowed_mentions: { parse: ['everyone'] }, ...passEmbed(passes, now) };
}

export function testEmbed(readable = [], unavailable = []) {
  const lines = [
    'Cloud monitor is running on GitHub Actions. Your PC can be switched off.',
    '',
    'Checks run every 5 minutes when GitHub scheduling allows. X and Reddit public searches use a daily free-credit budget.',
    '',
    `**Sources readable:** ${readable.map(escapeMarkdown).join(', ') || 'none yet'}`,
  ];
  if (unavailable.length) lines.push(`**Temporarily unavailable:** ${unavailable.map(escapeMarkdown).join(', ')}`);
  return { embeds: [{ title: 'Claude Pass Radar is live', description: lines.join('\n').slice(0, MAX_DESCRIPTION), color: COLORS.notice }] };
}

export function noticePayload(title, description) {
  return { embeds: [{ title, description: String(description).slice(0, MAX_DESCRIPTION), color: COLORS.notice }] };
}
