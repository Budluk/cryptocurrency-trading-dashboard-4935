import { describe, expect, it } from 'bun:test';
import { b3EventId, verifyB3Signature } from './b3Authentication.ts';
const secret = 'test-only-not-a-real-credential';
const now = 1796169600000;
async function sign(body: string, timestamp: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${body}`)));
  return btoa(String.fromCharCode(...bytes));
}
describe('B3 signed alerts', () => {
  it('accepts fresh HMAC and rejects missing signature', async () => {
    const ts = String(now), body = '{"market":"B3"}';
    expect(await verifyB3Signature(body, await sign(body, ts), ts, secret, now)).toBe(true);
    expect(await verifyB3Signature(body, null, ts, secret, now)).toBe(false);
  });
  it('rejects modified body and timestamp', async () => {
    const ts = String(now), sig = await sign('original', ts);
    expect(await verifyB3Signature('modified', sig, ts, secret, now)).toBe(false);
    expect(await verifyB3Signature('original', sig, String(now+1), secret, now)).toBe(false);
  });
  it('rejects alerts older than two minutes', async () => {
    const ts = String(now-120001);
    expect(await verifyB3Signature('body', await sign('body', ts), ts, secret, now)).toBe(false);
  });
  it('deduplicates across instances with stable primary keys', async () => {
    expect(await b3EventId('event1')).toBe(await b3EventId('event1'));
    expect(await b3EventId('event1')).not.toBe(await b3EventId('event2'));
  });
});
