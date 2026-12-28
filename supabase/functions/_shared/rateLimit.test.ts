import { test, expect, beforeEach, afterEach } from 'bun:test';
import {
  checkRateLimit, getClientIdentifier, createRateLimitResponse, rateLimitHeaders,
  resetRateLimitMemory, rateLimitMemorySize, parseDistributedRateLimit,
} from './rateLimit.ts';

// Mock Request for testing
function createMockRequest(headers: Record<string, string> = {}): Request {
  const h = new Headers(headers);
  return new Request('https://example.com', { headers: h });
}

beforeEach(() => {
  // Clear any global state if needed
});

afterEach(() => {
  // Cleanup
});

test('checkRateLimit allows requests under limit', async () => {
  const identifier = 'test-user-1';
  const config = { maxRequests: 5, windowMs: 60_000 };
  
  for (let i = 0; i < 5; i++) {
    const result = await checkRateLimit(identifier, config);
    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(5 - i - 1);
  }
});

test('checkRateLimit blocks requests over limit', async () => {
  const identifier = 'test-user-2';
  const config = { maxRequests: 3, windowMs: 60_000 };
  
  await checkRateLimit(identifier, config);
  await checkRateLimit(identifier, config);
  await checkRateLimit(identifier, config);
  
  const result = await checkRateLimit(identifier, config);
  expect(result.allowed).toBe(false);
  expect(result.remaining).toBe(0);
});

test('checkRateLimit resets after window', async () => {
  const identifier = 'test-user-3';
  const config = { maxRequests: 2, windowMs: 100 }; // 100ms window
  
  await checkRateLimit(identifier, config);
  await checkRateLimit(identifier, config);
  
  let result = await checkRateLimit(identifier, config);
  expect(result.allowed).toBe(false);
  
  // Wait for window to expire
  await new Promise(resolve => setTimeout(resolve, 150));
  
  result = await checkRateLimit(identifier, config);
  expect(result.allowed).toBe(true);
  expect(result.remaining).toBe(1);
});

test('getClientIdentifier hashes the whole Bearer token without exposing it', () => {
  const req = createMockRequest({ 'authorization': 'Bearer abcdefghijklmnopqrstuvwxyz' });
  const id = getClientIdentifier(req);
  expect(id.startsWith('user:')).toBe(true);
  expect(id).not.toContain('abcdefghijklmnop');
  expect(id).toBe(getClientIdentifier(createMockRequest({ 'authorization': 'Bearer abcdefghijklmnopqrstuvwxyz' })));
});

test('getClientIdentifier separates tokens that share the same JWT header', () => {
  // Todo JWT do Supabase começa com o mesmo header Base64; truncar em 16
  // caracteres colocava todos os usuários no mesmo bucket.
  const header = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';
  const a = getClientIdentifier(createMockRequest({ 'authorization': `Bearer ${header}.payload-a.sig` }));
  const b = getClientIdentifier(createMockRequest({ 'authorization': `Bearer ${header}.payload-b.sig` }));
  expect(a).not.toBe(b);
});

test('getClientIdentifier hashes the API key', () => {
  const req = createMockRequest({ 'x-api-key': 'my-api-key-12345' });
  const id = getClientIdentifier(req);
  expect(id.startsWith('apikey:')).toBe(true);
  expect(id).not.toContain('my-api-key-12345');
  expect(id).toBe(getClientIdentifier(createMockRequest({ 'x-api-key': 'my-api-key-12345' })));
});

test('getClientIdentifier falls back to IP and uses the proxy-appended value', () => {
  const req = createMockRequest({ 'x-forwarded-for': '192.168.1.1, 10.0.0.1' });
  const id = getClientIdentifier(req);
  // O valor mais à direita é o acrescentado pelo proxy; o da esquerda pode
  // ser forjado pelo cliente.
  expect(id).toBe('ip:10.0.0.1');
  const spoofed = getClientIdentifier(createMockRequest({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }));
  expect(spoofed).toBe(id);
  expect(getClientIdentifier(createMockRequest({ 'x-real-ip': '198.51.100.9' }))).toBe('ip:198.51.100.9');
});

test('different bearer tokens do not share a rate limit bucket', async () => {
  const config = { maxRequests: 1, windowMs: 60_000 };
  const reqA = createMockRequest({ 'authorization': 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.user-a.sig' });
  const reqB = createMockRequest({ 'authorization': 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.user-b.sig' });
  await checkRateLimit(getClientIdentifier(reqA), config);
  const blocked = await checkRateLimit(getClientIdentifier(reqA), config);
  const other = await checkRateLimit(getClientIdentifier(reqB), config);
  expect(blocked.allowed).toBe(false);
  expect(other.allowed).toBe(true);
});

test('getClientIdentifier uses unknown for missing IP', () => {
  const req = createMockRequest({});
  const id = getClientIdentifier(req);
  expect(id).toBe('ip:unknown');
});

test('createRateLimitResponse returns 429 with correct headers', async () => {
  const result = await checkRateLimit('test-response', { maxRequests: 1, windowMs: 60_000 });
  await checkRateLimit('test-response', { maxRequests: 1, windowMs: 60_000 }); // Exceed
  
  const response = createRateLimitResponse(result, { 'Access-Control-Allow-Origin': '*' });
  
  expect(response.status).toBe(429);
  expect(response.headers.get('Content-Type')).toBe('application/json');
  expect(response.headers.get('X-RateLimit-Limit')).toBeDefined();
  expect(response.headers.get('X-RateLimit-Remaining')).toBe('0');
  expect(response.headers.get('Retry-After')).toBeDefined();
});

test('rateLimitHeaders returns correct header values', () => {
  const mockResult = {
    allowed: true,
    remaining: 5,
    resetTime: Date.now() + 60_000,
    totalRequests: 5,
  };
  
  const headers = rateLimitHeaders(mockResult);
  
  expect(headers['X-RateLimit-Limit']).toBe('10');
  expect(headers['X-RateLimit-Remaining']).toBe('5');
  expect(headers['X-RateLimit-Reset']).toBeDefined();
  expect(headers['Retry-After']).toBe('0');
});

test('different identifiers have separate limits', async () => {
  const config = { maxRequests: 2, windowMs: 60_000 };
  
  await checkRateLimit('user-a', config);
  await checkRateLimit('user-a', config);
  
  const resultA = await checkRateLimit('user-a', config);
  const resultB = await checkRateLimit('user-b', config);
  
  expect(resultA.allowed).toBe(false);
  expect(resultB.allowed).toBe(true);
});

test('rate limit works with custom keyPrefix', async () => {
  const identifier = 'test-prefix';
  const config1 = { maxRequests: 1, windowMs: 60_000, keyPrefix: 'prefix1' };
  const config2 = { maxRequests: 1, windowMs: 60_000, keyPrefix: 'prefix2' };
  
  await checkRateLimit(identifier, config1);
  const result1 = await checkRateLimit(identifier, config1);
  expect(result1.allowed).toBe(false);
  
  const result2 = await checkRateLimit(identifier, config2);
  expect(result2.allowed).toBe(true); // Different prefix = separate bucket
});

test('in-memory fallback keeps the store bounded even with many distinct identifiers', async () => {
  resetRateLimitMemory();
  const config = { maxRequests: 5, windowMs: 60_000, keyPrefix: 'bound-test' };
  // Muitos identificadores distintos (ex.: ataque por IP/token forjado) não
  // podem fazer o Map crescer sem limite.
  for (let i = 0; i < 5_200; i++) {
    await checkRateLimit(`id-${i}`, config);
  }
  expect(rateLimitMemorySize()).toBeLessThanOrEqual(5_001);
  expect(rateLimitMemorySize()).toBeGreaterThan(4_000);
  resetRateLimitMemory();
});

test('blocked requests keep the bucket capped and stay blocked', async () => {
  resetRateLimitMemory();
  const config = { maxRequests: 2, windowMs: 60_000, keyPrefix: 'cap-test' };
  for (let i = 0; i < 50; i++) await checkRateLimit('hammer', config);
  const result = await checkRateLimit('hammer', config);
  expect(result.allowed).toBe(false);
  expect(result.remaining).toBe(0);
  expect(result.totalRequests).toBe(3);
  resetRateLimitMemory();
});

test('usa o RPC distribuído quando configurado e envia a chave de serviço no cabeçalho', async () => {
  resetRateLimitMemory();
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify([{ allowed: true, remaining: 4, reset_time: 1_800_000_000_000, total_requests: 1 }]), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const result = await checkRateLimit('user-1', { maxRequests: 5, windowMs: 60_000 }, undefined, {
    distributed: { url: 'https://proj.supabase.co/', serviceRoleKey: 'service-key' },
    fetchImpl,
  });

  expect(result).toEqual({ allowed: true, remaining: 4, resetTime: 1_800_000_000_000, totalRequests: 1 });
  expect(calls).toHaveLength(1);
  expect(calls[0].url).toBe('https://proj.supabase.co/rest/v1/rpc/consume_rate_limit');
  expect(calls[0].init?.method).toBe('POST');
  const headers = calls[0].init?.headers as Record<string, string>;
  expect(headers.apikey).toBe('service-key');
  expect(headers.Authorization).toBe('Bearer service-key');
  expect(JSON.parse(String(calls[0].init?.body))).toEqual({
    p_key: 'ratelimit:user-1', p_window_ms: 60_000, p_max: 5,
  });
  // O bucket distribuído respondeu: nada foi gravado na memória local.
  expect(rateLimitMemorySize()).toBe(0);
});

test('respeita bloqueio vindo do RPC distribuído (array ou objeto)', async () => {
  const blocked = { allowed: false, remaining: 0, reset_time: 123, total_requests: 6 };
  const fetchImpl = (async () => new Response(JSON.stringify([blocked]), { status: 200 })) as typeof fetch;
  const result = await checkRateLimit('user-2', { maxRequests: 5, windowMs: 60_000 }, undefined, {
    distributed: { url: 'https://proj.supabase.co', serviceRoleKey: 'k' }, fetchImpl,
  });
  expect(result.allowed).toBe(false);
  expect(result.totalRequests).toBe(6);

  expect(parseDistributedRateLimit(blocked)).toEqual({ allowed: false, remaining: 0, resetTime: 123, totalRequests: 6 });
  expect(parseDistributedRateLimit(null)).toBeNull();
  expect(parseDistributedRateLimit({ allowed: true })).toBeNull();
  expect(parseDistributedRateLimit({ allowed: 'yes', remaining: 1, reset_time: 1, total_requests: 1 })).toBeNull();
});

test('cai no fallback em memória quando o RPC falha, devolve erro ou payload inválido', async () => {
  resetRateLimitMemory();
  const config = { maxRequests: 1, windowMs: 60_000, keyPrefix: 'fallback-rpc' };
  const distributed = { url: 'https://proj.supabase.co', serviceRoleKey: 'k' };
  const failing = (async () => new Response('erro', { status: 500 })) as typeof fetch;
  const networkDown = (async () => { throw new Error('rede fora'); }) as typeof fetch;
  const invalid = (async () => new Response(JSON.stringify({ nada: true }), { status: 200 })) as typeof fetch;

  const first = await checkRateLimit('u', config, undefined, { distributed, fetchImpl: failing });
  expect(first.allowed).toBe(true);
  const second = await checkRateLimit('u', config, undefined, { distributed, fetchImpl: networkDown });
  expect(second.allowed).toBe(false); // o bucket local contou as duas chamadas
  const third = await checkRateLimit('u', config, undefined, { distributed, fetchImpl: invalid });
  expect(third.allowed).toBe(false);
  expect(rateLimitMemorySize()).toBe(1);
  resetRateLimitMemory();
});