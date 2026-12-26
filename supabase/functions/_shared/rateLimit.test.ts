import { test, expect, beforeEach, afterEach } from 'bun:test';
import {
  checkRateLimit, getClientIdentifier, createRateLimitResponse, rateLimitHeaders,
  resetRateLimitMemory, rateLimitMemorySize,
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