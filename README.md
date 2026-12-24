# Claude referral monitor (Discord)

Checks public feeds and a guest pass directory for new `claude.ai/referral/` links and posts them to a Discord webhook. Runs on standard GitHub Actions Ubuntu runners every five minutes when GitHub scheduling allows. Your computer can be off.

The repository is public so standard Actions compute is free. The Discord webhook URL lives in encrypted repository secrets. State contains hashes of delivered referral codes and daily source availability. No paid search or model API is used. No Actions artifacts or caches are created.

## Sources and filtering

Reads the public guest pass directory at claudecoworkcourse.com, NodeLoc and Linux.do RSS feeds, Hacker News search, and public Reddit posts and comments. Source access varies, especially Reddit, which may block cloud runners. Each run logs accessible and unavailable sources. If all sources fail, the bot sends an outage alert once per day and subsequent runs retry.

X/Twitter uses Weir's public-post keyword search for `url:claude.ai/referral`, with no author restriction. Store its API key in the `WEIR_API_KEY` repository secret. Search results include publication times and expanded link targets. Replies can qualify. Native retweets are excluded to avoid repeating older offers. Coverage depends on the provider and X search indexing.

Weir provides 5,000 recurring free credits per month with no card. Each search costs one credit plus one per X post or three per Reddit post. The monitor divides the remaining free balance over the days until the reset, checks the worst-case page cost before each call, and persists actual credits spent each day. Search calls are serialized to protect the shared budget. A daily cap pauses those searches until tomorrow. Insufficient free credits pause them until the monthly reset, with one Discord notice per month. It never purchases credits or deliberately consumes a paid balance. Overlapping windows reduce missed posts, cursors preserve backlog, and checkpoints advance after successful Discord delivery.

Reddit feeds are read with a personal RSS feed token (`REDDIT_FEED_TOKEN` and `REDDIT_USERNAME` secrets, from reddit.com/prefs/feeds), because Reddit blocks anonymous feed requests from cloud servers. Reddit public keyword search also uses Weir, across communities rather than a fixed account list. This searches post titles and bodies, not all comment text. Direct Reddit developer access was requested on November 18, 2026 and is awaiting approval. The provider integration is independent of that request.

On HTTP 429 or 503 the monitor waits at least 30 minutes, respecting longer Retry-After headers. On HTTP 403 it waits at least six hours. Access to blocked Reddit sources through the approved Data API requires separate credentials and Reddit approval. At setup, Weir also reported that Reddit was refusing its requests. Failed provider calls are not charged, and scheduled retries resume when that source recovers.

Only links with source publication dates within the last 20 minutes qualify, because passes are usually claimed within minutes and the window must exceed the 15-minute keyword search gap. Reddit communities are read one at a time, spaced about two seconds apart. Scans run every 5 minutes; the credit-based X and Reddit keyword searches run at most every 15 minutes. Validating a link before alerting is not possible for free, since claude.ai pages sit behind a Cloudflare challenge. Crossed-out links, directory entries marked retired, and offers explicitly marked claimed or expired are excluded. Query strings are removed and sent codes are deduplicated persistently. Availability at redemption remains unverified.

## Alert format

Each alert is one Discord webhook message with `@everyone` in the content (mentions allowed for alerts only) plus an embed. Up to five passes go in one message. Every pass shows its source, age, the bare referral link (Discord autolinks it for one click), and a `Source` link. Webhook messages cannot carry buttons, so "mark used" is replaced by live redemption checks.

## Redemption checks

`claude.ai` sits behind Cloudflare, so the monitor reads `claude.ai/api/referral/code/<code>` through the r.jina.ai reader. A link already redeemed before posting is skipped and remembered, never announced. Delivered alerts are re-checked for an hour; a link redeemed after posting gets wrapped in Discord strikethrough (`~~link~~`) by editing the original message through the webhook. Failed checks are treated as unknown: the link is posted anyway or left alone.

r.jina.ai allows 20 anonymous requests per minute per IP; GitHub Actions runners get fresh IPs per job, so a scan stays under it. Add an optional `JINA_API_KEY` secret for more headroom.

## Operation

Create a webhook in the Discord channel you want alerts in (Channel settings → Integrations → Webhooks → New Webhook) or reuse an existing webhook URL, then store it as the `DISCORD_WEBHOOK_URL` repository secret.

Keys and secrets:

- `DISCORD_WEBHOOK_URL` — required. Where alerts go.
- `WEIR_API_KEY` — X public keyword search. The free tier has 2,000 credits/month and can be briefly rate-limited with Retry-After; the monitor backs off and retries.
- `REDDIT_FEED_TOKEN` + `REDDIT_USERNAME` — Reddit posts, comments, and Reddit search RSS (from reddit.com/prefs/feeds while logged in). Without them Reddit blocks cloud runners; Weir's Reddit search is currently refused by Reddit.
- `JINA_API_KEY` — optional, only for higher reader rate limits.
- The guest pass directory, NodeLoc, and Hacker News need no keys. Linux.do falls back to r.jina.ai when Cloudflare rejects the runner IP.

Open Actions → Claude referral monitor → Run workflow for an immediate scan. Enable the test-delivery input for a Discord connectivity test. Disable the workflow from its Actions menu to stop monitoring, or set `"paused": true` in `state.json`.

GitHub schedules can be delayed or skipped during high load; in December 2026 they ran only 1–5 times a day. For a reliable cadence, an external timer (for example cron-job.org) calls the workflow's `workflow_dispatch` API every 5 minutes with a fine-grained token limited to this repository's Actions. A small daily state commit keeps normal repository activity present. GitHub can disable public-repository schedules after 60 days without activity, so check Actions if alerts stop.

## Development

Use Node.js 22 or newer. Run `npm ci`, then `npm test`. Use `node monitor.mjs --dry-run` to scan without sending messages or updating state. For delivery, set `DISCORD_WEBHOOK_URL` in the environment or in a local `.env` (gitignored). Never commit credentials.
