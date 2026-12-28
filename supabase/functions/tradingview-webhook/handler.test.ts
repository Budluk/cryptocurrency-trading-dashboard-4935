import { beforeEach, describe, expect, test } from 'bun:test';
import { createTradingViewWebhookHandler, resetWebhookCooldown, type WebhookAuditEvent, type WebhookDeps } from './handler.ts';

const SECRET = 'test-webhook-secret';
// Sexta 27/11/2026 11:00 BRT: dentro do pregão e com WINZ26/WDOZ26 vigentes.
const NOW_MS = Date.parse('2026-11-27T14:00:00.000Z');
const VALID_BODY = JSON.stringify({
  action: 'buy',
  symbol: 'WINZ26',
  price: 130000,
  confidence: 90,
  stop_loss: 129500,
  take_profit: 131000,
});

async function sign(body: string, timestamp: number, secret = SECRET): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${body}`));
  return btoa(String.fromCharCode(...new Uint8Array(mac)));
}

async function signedRequest(
  body: string,
  options: { timestamp?: number; secret?: string; headers?: Record<string, string>; method?: string } = {},
): Promise<Request> {
  const timestamp = options.timestamp ?? NOW_MS;
  const signature = await sign(body, timestamp, options.secret ?? SECRET);
  return new Request('https://proj.supabase.co/functions/v1/tradingview-webhook', {
    method: options.method ?? 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-B3-Timestamp': String(timestamp),
      'X-B3-Signature': signature,
      ...options.headers,
    },
    body: options.method === 'GET' || options.method === 'HEAD' ? undefined : body,
  });
}

type Harness = {
  deps: WebhookDeps;
  signals: Record<string, unknown>[];
  ticks: Record<string, unknown>[];
  audits: WebhookAuditEvent[];
  logs: string[];
};

function makeHarness(overrides: Partial<WebhookDeps> = {}): Harness {
  const signals: Record<string, unknown>[] = [];
  const ticks: Record<string, unknown>[] = [];
  const audits: WebhookAuditEvent[] = [];
  const logs: string[] = [];
  const deps: WebhookDeps = {
    getSecret: () => SECRET,
    insertSignal: async (row) => { signals.push(row); return { error: null }; },
    insertTick: async (row) => { ticks.push(row); return { error: null }; },
    audit: (event) => { audits.push(event); },
    now: () => NOW_MS,
    log: (line) => { logs.push(line); },
    errorLog: (line) => { logs.push(line); },
    ...overrides,
  };
  return { deps, signals, ticks, audits, logs };
}

beforeEach(() => {
  resetWebhookCooldown();
});

describe('[tradingview-webhook] método, limite e validação básica', () => {
  test('405 para método diferente de POST sem chamar o banco', async () => {
    const h = makeHarness();
    const res = await createTradingViewWebhookHandler(h.deps)(new Request('https://x/', { method: 'GET' }));
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
    expect(h.signals).toHaveLength(0);
    expect(h.audits.at(-1)).toMatchObject({ outcome: 'rejected', reason: 'method_not_allowed', httpStatus: 405 });
  });

  test('429 quando o rate limit bloqueia, com cabeçalhos e sem gravar', async () => {
    const h = makeHarness({
      rateLimit: async () => ({ allowed: false, remaining: 0, resetTime: Date.now() + 30_000, totalRequests: 31 }),
    });
    const req = await signedRequest(VALID_BODY);
    const res = await createTradingViewWebhookHandler(h.deps)(req);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).not.toBeNull();
    expect(h.signals).toHaveLength(0);
  });

  test('413 para corpo acima de 8 KiB', async () => {
    const h = makeHarness();
    const big = JSON.stringify({ symbol: 'WINZ26', pad: 'x'.repeat(9000) });
    const res = await createTradingViewWebhookHandler(h.deps)(await signedRequest(big));
    expect(res.status).toBe(413);
    expect(h.signals).toHaveLength(0);
    expect(h.audits.at(-1)).toMatchObject({ outcome: 'rejected', reason: 'payload_too_large', httpStatus: 413 });
  });

  test('400 para JSON inválido ou que não é objeto', async () => {
    const h = makeHarness();
    const handle = createTradingViewWebhookHandler(h.deps);
    for (const body of ['{nao é json', '[1,2,3]', '"texto"', 'null']) {
      const res = await handle(await signedRequest(body));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'Invalid JSON' });
    }
    expect(h.audits.every((a) => a.reason === 'invalid_json')).toBe(true);
    expect(h.signals).toHaveLength(0);
  });
});

describe('[tradingview-webhook] autenticação HMAC v1', () => {
  test('503 quando B3_WEBHOOK_SECRET não está configurado', async () => {
    const h = makeHarness({ getSecret: () => undefined });
    const res = await createTradingViewWebhookHandler(h.deps)(await signedRequest(VALID_BODY));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'Webhook authentication not configured' });
    expect(h.audits.at(-1)).toMatchObject({ outcome: 'rejected', reason: 'secret_not_configured', httpStatus: 503 });
    expect(h.signals).toHaveLength(0);
  });

  test('401 sem assinatura', async () => {
    const h = makeHarness();
    const req = new Request('https://x/', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: VALID_BODY,
    });
    const res = await createTradingViewWebhookHandler(h.deps)(req);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Missing signature' });
    expect(h.audits.at(-1)).toMatchObject({ outcome: 'rejected', reason: 'missing_signature', httpStatus: 401 });
  });

  test('401 para assinatura inválida, segredo errado, timestamp expirado ou corpo adulterado', async () => {
    const h = makeHarness();
    const handle = createTradingViewWebhookHandler(h.deps);

    const wrongSecret = await signedRequest(VALID_BODY, { secret: 'outro-segredo' });
    expect((await handle(wrongSecret)).status).toBe(401);

    const stale = await signedRequest(VALID_BODY, { timestamp: NOW_MS - 121_000 });
    expect((await handle(stale)).status).toBe(401);

    const valid = await signedRequest(VALID_BODY);
    const tampered = new Request('https://x/', {
      method: 'POST',
      headers: valid.headers,
      body: VALID_BODY.replace('130000', '999999'),
    });
    const res = await handle(tampered);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Invalid signature' });
    expect(h.audits.at(-1)).toMatchObject({ outcome: 'rejected', reason: 'invalid_signature', httpStatus: 401 });
    expect(h.signals).toHaveLength(0);
  });
});

describe('[tradingview-webhook] regras de negócio (signal_only)', () => {
  test('400 unsupported_market para alerta autenticado que não é B3', async () => {
    const h = makeHarness();
    const body = JSON.stringify({ action: 'buy', symbol: 'BTCUSDT', price: 50000, confidence: 95, market: 'BYBIT' });
    const res = await createTradingViewWebhookHandler(h.deps)(await signedRequest(body));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ status: 'ignored', reason: 'unsupported_market', mode: 'signal_only' });
    expect(h.signals).toHaveLength(0);
    expect(h.audits.at(-1)).toMatchObject({ outcome: 'rejected', reason: 'unsupported_market', httpStatus: 400 });
  });

  test('200 ignored para confiança baixa ou contrato inválido', async () => {
    const h = makeHarness();
    const handle = createTradingViewWebhookHandler(h.deps);
    const low = JSON.stringify({ action: 'buy', symbol: 'WINZ26', price: 130000, confidence: 50 });
    const res = await handle(await signedRequest(low));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ignored', mode: 'signal_only' });

    const invalid = JSON.stringify({ action: 'buy', symbol: 'WINZ25', price: 130000, confidence: 95 });
    const res2 = await handle(await signedRequest(invalid));
    expect(res2.status).toBe(200);
    expect((await res2.json()).status).toBe('ignored');
    expect(h.signals).toHaveLength(0);
    expect(h.audits.filter((a) => a.outcome === 'ignored')).toHaveLength(2);
  });

  test('grava sinal + tick com id determinístico e audita recorded', async () => {
    const h = makeHarness();
    const res = await createTradingViewWebhookHandler(h.deps)(await signedRequest(VALID_BODY));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'recorded', mode: 'signal_only', symbol: 'WINZ26', side: 'BUY' });
    expect(h.signals).toHaveLength(1);
    expect(h.ticks).toHaveLength(1);
    expect(h.signals[0]).toMatchObject({
      symbol: 'WINZ26', side: 'BUY', source: 'tradingview-webhook', mode: 'signal_only', executed: false,
    });
    expect(h.signals[0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(h.audits.at(-1)).toMatchObject({
      outcome: 'recorded', symbol: 'WINZ26', side: 'BUY', httpStatus: 200, eventId: h.signals[0].id,
    });
    // Log/auditoria nunca contêm o segredo nem a assinatura.
    expect(h.logs.join('\n')).not.toContain(SECRET);
    expect(JSON.stringify(h.audits)).not.toContain(SECRET);
  });

  test('cooldown do isolate: segunda chamada idêntica em <5s é ignorada sem tocar no banco', async () => {
    const h = makeHarness();
    const handle = createTradingViewWebhookHandler(h.deps);
    const first = await handle(await signedRequest(VALID_BODY));
    expect(first.status).toBe(200);
    const second = await handle(await signedRequest(VALID_BODY));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ status: 'ignored', reason: 'duplicate', mode: 'signal_only' });
    expect(h.signals).toHaveLength(1);
    expect(h.audits.at(-1)).toMatchObject({ outcome: 'ignored', reason: 'duplicate', httpStatus: 200 });
  });

  test('duplicata detectada no banco (23505) responde 200 ignored duplicate', async () => {
    const h = makeHarness({ insertSignal: async () => ({ error: { code: '23505' } }) });
    const res = await createTradingViewWebhookHandler(h.deps)(await signedRequest(VALID_BODY));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ignored', reason: 'duplicate', mode: 'signal_only' });
    expect(h.ticks).toHaveLength(0);
    expect(h.audits.at(-1)).toMatchObject({ outcome: 'ignored', reason: 'duplicate', httpStatus: 200 });
  });

  test('erro ao gravar sinal devolve 500 genérico e audita error', async () => {
    const h = makeHarness({ insertSignal: async () => ({ error: { code: '08006' } }) });
    const res = await createTradingViewWebhookHandler(h.deps)(await signedRequest(VALID_BODY));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ status: 'error', message: 'Não foi possível processar o alerta' });
    expect(h.audits.at(-1)).toMatchObject({ outcome: 'error', reason: 'processing_failed', httpStatus: 500 });
    expect(h.logs.join('\n')).not.toContain('08006');
  });

  test('falha no tick não desfaz o sinal gravado e fica registrada na auditoria', async () => {
    const h = makeHarness({ insertTick: async () => ({ error: new Error('tick down') }) });
    const res = await createTradingViewWebhookHandler(h.deps)(await signedRequest(VALID_BODY));
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('recorded');
    expect(h.signals).toHaveLength(1);
    expect(h.audits.at(-1)).toMatchObject({ outcome: 'recorded', reason: 'tick_persist_failed' });
  });

  test('falha na auditoria (migration pendente) nunca quebra o webhook', async () => {
    const h = makeHarness({ audit: async () => { throw new Error('relation does not exist'); } });
    const res = await createTradingViewWebhookHandler(h.deps)(await signedRequest(VALID_BODY));
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('recorded');
    expect(h.logs.some((line) => line.includes('audit_failed'))).toBe(true);
  });

  test('web push best-effort recebe o aviso do sinal gravado, sem segredo', async () => {
    const pushes: unknown[] = [];
    const h = makeHarness({ push: (payload) => { pushes.push(payload); } });
    const res = await createTradingViewWebhookHandler(h.deps)(await signedRequest(VALID_BODY));
    expect(res.status).toBe(200);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toEqual({
      title: 'Sinal B3 · WINZ26 compra',
      body: 'COMPRA 1 WINZ26 @ 130000 (90%) · paper, sem ordem real',
      tag: `b3-signal-${h.signals[0].id}`,
      url: '/',
    });
    expect(JSON.stringify(pushes)).not.toContain(SECRET);
  });

  test('falha no web push não muda a resposta e fica apenas no log', async () => {
    const h = makeHarness({ push: async () => { throw new Error('push service down'); } });
    const res = await createTradingViewWebhookHandler(h.deps)(await signedRequest(VALID_BODY));
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('recorded');
    expect(h.signals).toHaveLength(1);
    expect(h.logs.some((line) => line.includes('"push_failed"'))).toBe(true);
    expect(h.logs.join('\n')).not.toContain('push service down');
  });

  test('não envia web push para duplicata ou alerta ignorado', async () => {
    const pushes: unknown[] = [];
    const h = makeHarness({ push: (payload) => { pushes.push(payload); } });
    const handle = createTradingViewWebhookHandler(h.deps);
    await handle(await signedRequest(VALID_BODY));
    await handle(await signedRequest(VALID_BODY));
    const low = JSON.stringify({ action: 'buy', symbol: 'WINZ26', price: 130000, confidence: 50 });
    await handle(await signedRequest(low));
    expect(pushes).toHaveLength(1);
  });

  test('logs estruturados não expõem corpo, assinatura nem segredo', async () => {
    const h = makeHarness();
    const req = await signedRequest(VALID_BODY);
    const signature = req.headers.get('X-B3-Signature')!;
    await createTradingViewWebhookHandler(h.deps)(req);
    const joined = h.logs.join('\n');
    expect(joined).not.toContain('"stop_loss"');
    expect(joined).not.toContain(signature);
    expect(joined).not.toContain(SECRET);
    const parsed = h.logs.map((line) => { try { return JSON.parse(line); } catch { return { raw: line }; } });
    expect(parsed.some((entry) => entry.event === 'b3_webhook' && entry.outcome === 'recorded')).toBe(true);
  });
});
