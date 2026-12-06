import { afterEach, expect, test } from 'bun:test';
import { aiFetch, normalizeFreeEndpoint, __resetRouterState } from './aiRouter.ts';

const originalFetch = globalThis.fetch;
const env: Record<string, string> = { FREELLMAPI_URL: 'https://unit.test/v1/chat/completions', GROQ_API_KEY: 'test-only' };
(globalThis as unknown as { Deno: unknown }).Deno = { env: { get: (key: string) => env[key] } };
afterEach(() => { globalThis.fetch = originalFetch; __resetRouterState(); });

test('tunnel root, v1 and full endpoint resolve to one completion path', () => {
  for (const value of [' https://unit.test/ ', 'https://unit.test/v1/', 'https://unit.test/v1/chat/completions/']) {
    expect(normalizeFreeEndpoint(value)).toBe('https://unit.test/v1/chat/completions');
  }
  expect(normalizeFreeEndpoint('https://unit.test/proxy/v1')).toBe('https://unit.test/proxy/v1/chat/completions');
});
test('invalid URLs or embedded credentials are rejected without disclosure', () => {
  for (const value of ['not-a-url', 'http://unit.test', 'https://user:secret@unit.test', 'https://unit.test/?key=secret']) expect(normalizeFreeEndpoint(value)).toBeNull();
});
test('diagnostic timeout falls back without waiting for the default 45 seconds', async () => {
  const attempted: string[] = [];
  globalThis.fetch = (async (url, init) => {
    attempted.push(String(url));
    if (String(url).includes('unit.test')) {
      await new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('private details')), { once: true }));
    }
    return new Response('{"choices":[{"message":{"content":"OK"}}]}');
  }) as typeof fetch;
  const attempts: unknown[] = [];
  const response = await aiFetch({ body: '{}' }, { skipGateway: true, providerTimeoutMs: 10, onAttempt: a => attempts.push(a) });
  expect(response.ok).toBe(true);
  expect(attempted).toEqual(['https://unit.test/v1/chat/completions', 'https://api.groq.com/openai/v1/chat/completions']);
  expect(attempts[0]).toEqual({ provider: 'freellmapi', outcome: 'network_error' });
  expect(JSON.stringify(attempts)).not.toContain('private details');
});