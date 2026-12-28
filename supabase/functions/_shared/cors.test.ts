import { afterEach, describe, expect, test } from 'bun:test';
import {
  applyCors,
  corsHeadersFor,
  getAllowedOrigins,
  guardCors,
  isOriginAllowed,
  normalizeOrigin,
} from './cors.ts';

const PROD = 'https://cryptocurrency-trading-dashboard-4935.lovable.app';

function req(headers: Record<string, string> = {}, method = 'POST'): Request {
  return new Request('https://example.test/functions/v1/bybit-trading', { method, headers });
}

const originalDeno = (globalThis as { Deno?: unknown }).Deno;
afterEach(() => {
  if (originalDeno === undefined) delete (globalThis as { Deno?: unknown }).Deno;
  else (globalThis as { Deno?: unknown }).Deno = originalDeno;
});

describe('[cors] origens permitidas', () => {
  test('produção e localhost de desenvolvimento estão na lista padrão', () => {
    const origins = getAllowedOrigins();
    expect(origins).toContain(PROD);
    expect(origins).toContain('http://localhost:8080');
    expect(origins).toContain('http://127.0.0.1:4173');
  });

  test('origem de produção recebe ACAO com o próprio origin (sem wildcard)', () => {
    const headers = corsHeadersFor(req({ Origin: PROD }));
    expect(headers['Access-Control-Allow-Origin']).toBe(PROD);
    expect(headers['Vary']).toBe('Origin');
    expect(headers['Access-Control-Allow-Headers']).toContain('authorization');
  });

  test('origem desconhecida é negada com 403 e sem ACAO', () => {
    const r = req({ Origin: 'https://evil.example' });
    expect(isOriginAllowed(r)).toBe(false);
    const guard = guardCors(r);
    expect(guard.response?.status).toBe(403);
    expect(guard.response?.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(guard.headers['Access-Control-Allow-Origin']).toBeUndefined();
  });

  test('preflight de origem permitida responde 200 sem corpo; de origem negada não libera CORS', async () => {
    const ok = guardCors(req({ Origin: PROD }, 'OPTIONS'));
    expect(ok.response?.status).toBe(200);
    expect(ok.response?.headers.get('Access-Control-Allow-Origin')).toBe(PROD);

    const denied = guardCors(req({ Origin: 'https://evil.example' }, 'OPTIONS'));
    expect(denied.response?.status).toBe(200);
    expect(denied.response?.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  test('chamada sem Origin (webhook, service role, curl) continua permitida', () => {
    const r = req();
    expect(isOriginAllowed(r)).toBe(true);
    const guard = guardCors(r);
    expect(guard.response).toBeNull();
    expect(guard.headers['Access-Control-Allow-Origin']).toBeUndefined();
  });

  test('origin "null", esquema inválido e domínio só parecido não passam', () => {
    expect(normalizeOrigin('null')).toBeNull();
    expect(normalizeOrigin('javascript:alert(1)')).toBeNull();
    expect(isOriginAllowed(req({ Origin: 'null' }))).toBe(false);
    expect(isOriginAllowed(req({ Origin: `${PROD}.evil.example` }))).toBe(false);
    expect(isOriginAllowed(req({ Origin: 'http://cryptocurrency-trading-dashboard-4935.lovable.app' }))).toBe(false);
  });

  test('preview do Lovable deste projeto é aceito; preview de outro projeto não', () => {
    const id = '6a151d53-b1a6-4f3e-9635-8e3987d3dc9d';
    expect(isOriginAllowed(req({ Origin: `https://project--${id}.lovable.app` }))).toBe(true);
    expect(isOriginAllowed(req({ Origin: `https://id-preview--${id}.lovable.app` }))).toBe(true);
    expect(isOriginAllowed(req({ Origin: `https://${id}.lovable.app` }))).toBe(true);
    expect(isOriginAllowed(req({ Origin: `http://project--${id}.lovable.app` }))).toBe(false);
    const outro = '11111111-2222-4333-8444-555555555555';
    expect(isOriginAllowed(req({ Origin: `https://project--${outro}.lovable.app` }))).toBe(false);
    expect(isOriginAllowed(req({ Origin: `https://project--${id}.lovable.app.evil.example` }))).toBe(false);
  });

  test('ALLOWED_ORIGINS acrescenta origens extras sem remover as padrão', () => {
    (globalThis as { Deno?: unknown }).Deno = {
      env: { get: (key: string) => (key === 'ALLOWED_ORIGINS' ? 'https://painel.exemplo.com/, https://outro.exemplo.com' : undefined) },
    };
    const origins = getAllowedOrigins();
    expect(origins).toContain(PROD);
    expect(origins).toContain('https://painel.exemplo.com');
    expect(origins).toContain('https://outro.exemplo.com');
    expect(isOriginAllowed(req({ Origin: 'https://painel.exemplo.com' }))).toBe(true);
  });

  test('applyCors troca wildcard pelo origin permitido e preserva status/corpo/cabeçalhos', async () => {
    const inner = new Response(JSON.stringify({ ok: true }), {
      status: 201,
      headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json', 'X-Custom': '1' },
    });
    const out = applyCors(inner, corsHeadersFor(req({ Origin: PROD })));
    expect(out.status).toBe(201);
    expect(out.headers.get('Access-Control-Allow-Origin')).toBe(PROD);
    expect(out.headers.get('Content-Type')).toBe('application/json');
    expect(out.headers.get('X-Custom')).toBe('1');
    expect(await out.json()).toEqual({ ok: true });

    const noOrigin = applyCors(
      new Response('x', { headers: { 'Access-Control-Allow-Origin': '*' } }),
      corsHeadersFor(req()),
    );
    expect(noOrigin.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});
