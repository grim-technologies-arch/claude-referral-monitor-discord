import test from 'node:test';
import assert from 'node:assert/strict';
import { checkReferral, parseReferralCheck, referralCodeFromUrl } from './referral-check.mjs';

test('a wrapped referral API response reports validity', () => {
  const wrapped = JSON.stringify({ code: 200, data: { content: JSON.stringify({ code: 'abc123', is_valid: false }) } });
  assert.deepEqual(parseReferralCheck(wrapped), { known: true, valid: false });
  const live = JSON.stringify({ code: 200, data: { content: '{"code":"abc123","is_valid":true}' } });
  assert.deepEqual(parseReferralCheck(live), { known: true, valid: true });
});

test('Cloudflare challenges and junk are unknown, never treated as redeemed', () => {
  assert.deepEqual(parseReferralCheck('Performing security verification'), { known: false });
  assert.deepEqual(parseReferralCheck(JSON.stringify({ code: 200, data: { content: 'Just a moment...' } })), { known: false });
  assert.deepEqual(parseReferralCheck(''), { known: false });
  assert.deepEqual(parseReferralCheck(JSON.stringify({ code: 429, message: 'rate limited' })), { known: false });
});

test('checkReferral reads the JSON endpoint through the reader', async () => {
  let seen;
  const request = async (url, init) => {
    seen = { url, accept: init.headers.Accept };
    return new Response(JSON.stringify({ code: 200, data: { content: '{"code":"abc","is_valid":false}' } }), { status: 200 });
  };
  assert.deepEqual(await checkReferral('abc', { request }), { known: true, valid: false });
  assert.equal(seen.url, 'https://r.jina.ai/https://claude.ai/api/referral/code/abc');
  assert.equal(seen.accept, 'application/json');
  assert.deepEqual(await checkReferral('abc', { request: async () => new Response('nope', { status: 429 }) }), { known: false });
  assert.deepEqual(await checkReferral('abc', { request: async () => { throw new Error('down'); } }), { known: false });
  assert.deepEqual(await checkReferral('', { request }), { known: false });
});

test('codes are read from referral URLs', () => {
  assert.equal(referralCodeFromUrl('https://claude.ai/referral/QLmBPOq01g'), 'QLmBPOq01g');
  assert.equal(referralCodeFromUrl('https://claude.ai/referral/2BRF2YbmdQ?s=ios'), '2BRF2YbmdQ');
  assert.equal(referralCodeFromUrl('https://example.com/nope'), null);
});
