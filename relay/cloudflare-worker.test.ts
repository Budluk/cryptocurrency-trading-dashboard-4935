import { afterEach, expect, test } from 'bun:test';
import worker from './cloudflare-worker.js';
import { verifyB3Signature } from '../supabase/functions/tradingview-webhook/b3Authentication.ts';
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const alert = { market: 'B3', symbol: 'WINZ26', action: 'buy', price: 130000, confidence: 80 };
const env = { B3_WEBHOOK_SECRET: 'unit-test-secret-not-real' };
const request = (body = JSON.stringify(alert), ip = '52.89.214.238') => new Request('https://unit.test', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip }, body });

test('untrusted sources cannot obtain a signed alert', async () => {
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response('{}'); }) as typeof fetch;
  expect((await worker.fetch(request(undefined, '192.0.2.1'), env)).status).toBe(403);
  expect(calls).toBe(0);
});
test('rejects secret fields, non-B3 actions and oversized bodies before forwarding', async () => {
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response('{}'); }) as typeof fetch;
  expect((await worker.fetch(request(JSON.stringify({ ...alert, api_key: 'must-not-forward' })), env)).status).toBe(400);
  expect((await worker.fetch(request(JSON.stringify({ ...alert, market: 'CRYPTO' })), env)).status).toBe(400);
  expect((await worker.fetch(request('x'.repeat(8193)), env)).status).toBe(413);
  expect(calls).toBe(0);
});
test('valid alert signs the exact timestamp-bound body accepted by the panel', async () => {
  let verified = false;
  globalThis.fetch = (async (_url, init) => {
    const headers = new Headers(init?.headers);
    verified = await verifyB3Signature(String(init?.body), headers.get('X-B3-Signature'), headers.get('X-B3-Timestamp'), env.B3_WEBHOOK_SECRET);
    return new Response('{"private":"upstream-secret"}');
  }) as typeof fetch;
  const response = await worker.fetch(request(), env);
  expect(verified).toBe(true);
  expect(await response.json()).toEqual({ received: true });
});
test('upstream failures do not leak secrets or claim delivery', async () => {
  globalThis.fetch = (async () => new Response('upstream-secret', { status: 500 })) as typeof fetch;
  const response = await worker.fetch(request(), env);
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain('upstream-secret');
});