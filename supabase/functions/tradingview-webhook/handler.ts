import { verifyB3Signature, b3EventId } from './b3Authentication.ts';
import { checkRateLimit, createRateLimitResponse, getClientIdentifier, type RateLimitResult } from '../_shared/rateLimit.ts';
import { b3SignalRow, b3TickRow, describeB3Alert, validateB3Alert } from '../_shared/b3Signals.ts';
import { isB3Symbol } from '../_shared/exchangeRegistry.ts';
import { guardCors } from '../_shared/cors.ts';
import type { WebPushPayload } from '../_shared/webPush.ts';

// Webhook de sinais B3 (canal signal_only). O caminho legado da TradingView
// (HMAC sem timestamp, TRADINGVIEW_ENABLE_LIVE e place_order) foi aposentado:
// aqui nenhum alerta vira ordem — só grava b3_signals/b3_ticks (e a auditoria
// best-effort em b3_webhook_events).
//
// Este módulo concentra a lógica testável (sem Deno.serve nem Supabase real);
// `index.ts` só injeta o cliente Supabase e as variáveis de ambiente. Nunca
// registra corpo, assinatura ou segredo em log/auditoria.

export type WebhookOutcome = 'recorded' | 'ignored' | 'rejected' | 'error';

export type WebhookAuditEvent = {
  outcome: WebhookOutcome;
  reason?: string | null;
  symbol?: string | null;
  side?: string | null;
  httpStatus: number;
  eventId?: string | null;
  at?: Date;
};

export type WebhookDeps = {
  getSecret: () => string | undefined;
  insertSignal: (row: Record<string, unknown>) => Promise<{ error: { code?: string } | null }>;
  insertTick: (row: Record<string, unknown>) => Promise<{ error: unknown }>;
  /** Persistência da auditoria; falhas são apenas logadas (nunca quebram o webhook). */
  audit?: (event: WebhookAuditEvent) => Promise<unknown> | unknown;
  /**
   * Aviso Web Push best-effort (só para sinal B3 gravado). Falhas são logadas e
   * nunca mudam a resposta; stops e saídas continuam avaliados no painel.
   */
  push?: (payload: WebPushPayload) => Promise<unknown> | unknown;
  rateLimit?: (req: Request) => Promise<RateLimitResult>;
  now?: () => number;
  log?: (line: string) => void;
  errorLog?: (line: string) => void;
};

interface B3WebhookPayload {
  action?: unknown;
  symbol?: unknown;
  price?: unknown;
  confidence?: unknown;
  qty?: unknown;
  atr?: unknown;
  rsi?: unknown;
  stop_loss?: unknown;
  take_profit?: unknown;
  leverage?: unknown;
  market?: unknown;
  exchange?: unknown;
}

const MAX_BODY_BYTES = 8192;
const RATE_LIMIT = { maxRequests: 30, windowMs: 60_000 };
const COOLDOWN_MS = 5000;

const json = (body: unknown, status: number, headers: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });

// Proteção contra sinais duplicados no mesmo isolate (o id determinístico do
// evento também rejeita duplicatas no banco, inclusive entre instâncias).
const recentSignals = new Map<string, number>();

function canExecute(key: string, now: number, cooldownMs: number = COOLDOWN_MS): boolean {
  const last = recentSignals.get(key) || 0;
  if (now - last < cooldownMs) return false;
  recentSignals.set(key, now);
  return true;
}

/** Somente para testes: zera o cooldown em memória do isolate. */
export function resetWebhookCooldown(): void {
  recentSignals.clear();
}

function shortSymbol(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 24) : null;
}

export function createTradingViewWebhookHandler(deps: WebhookDeps): (req: Request) => Promise<Response> {
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? ((line: string) => console.log(line));
  const errorLog = deps.errorLog ?? ((line: string) => console.error(line));
  const rateLimitFn = deps.rateLimit
    ?? ((req: Request) => checkRateLimit(getClientIdentifier(req), RATE_LIMIT));

  async function audit(event: WebhookAuditEvent): Promise<void> {
    try {
      log(JSON.stringify({
        event: 'b3_webhook',
        outcome: event.outcome,
        reason: event.reason ?? null,
        symbol: event.symbol ?? null,
        side: event.side ?? null,
        status: event.httpStatus,
      }));
    } catch { /* log nunca derruba o webhook */ }
    if (!deps.audit) return;
    try {
      await deps.audit({ ...event, at: event.at ?? new Date(now()) });
    } catch {
      try { errorLog(JSON.stringify({ event: 'b3_webhook', outcome: 'audit_failed' })); } catch { /* ignora */ }
    }
  }

  async function respond(
    body: unknown,
    status: number,
    headers: Record<string, string>,
    event: Omit<WebhookAuditEvent, 'httpStatus'>,
  ): Promise<Response> {
    await audit({ ...event, httpStatus: status });
    return json(body, status, headers);
  }

  async function empty(status: number, headers: Record<string, string>, event: Omit<WebhookAuditEvent, 'httpStatus'>): Promise<Response> {
    await audit({ ...event, httpStatus: status });
    return new Response(null, { status, headers });
  }

  return async (req: Request): Promise<Response> => {
    const guard = guardCors(req);
    const corsHeaders = guard.headers;
    if (guard.response) return guard.response;

    if (req.method !== 'POST') {
      return empty(405, { ...corsHeaders, Allow: 'POST' }, { outcome: 'rejected', reason: 'method_not_allowed' });
    }

    // Rate limiting: 30 req/min por cliente (IP/API key/usuário; distribuído quando o RPC está disponível).
    const rateLimitResult = await rateLimitFn(req);
    if (!rateLimitResult.allowed) {
      try {
        log(JSON.stringify({ event: 'b3_webhook', outcome: 'rejected', reason: 'rate_limited', status: 429 }));
      } catch { /* ignora */ }
      return createRateLimitResponse(rateLimitResult, corsHeaders);
    }

    try {
      const body = await req.text();
      if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) {
        return empty(413, corsHeaders, { outcome: 'rejected', reason: 'payload_too_large' });
      }
      let peek: Record<string, unknown>;
      try {
        const parsed = JSON.parse(body);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
        peek = parsed;
      } catch {
        return respond({ error: 'Invalid JSON' }, 400, corsHeaders, { outcome: 'rejected', reason: 'invalid_json' });
      }

      // Autenticação única: HMAC-SHA256 v1 (timestamp.corpo) com B3_WEBHOOK_SECRET.
      const webhookSecret = deps.getSecret();
      if (!webhookSecret) {
        errorLog(JSON.stringify({ event: 'b3_webhook', outcome: 'rejected', reason: 'secret_not_configured' }));
        return respond({ error: 'Webhook authentication not configured' }, 503, corsHeaders, {
          outcome: 'rejected', reason: 'secret_not_configured', symbol: shortSymbol(peek.symbol),
        });
      }

      const signature = req.headers.get('X-B3-Signature');
      if (!signature) {
        return respond({ error: 'Missing signature' }, 401, corsHeaders, {
          outcome: 'rejected', reason: 'missing_signature', symbol: shortSymbol(peek.symbol),
        });
      }

      const isValid = await verifyB3Signature(body, signature, req.headers.get('X-B3-Timestamp'), webhookSecret, now());
      if (!isValid) {
        return respond({ error: 'Invalid signature' }, 401, corsHeaders, {
          outcome: 'rejected', reason: 'invalid_signature', symbol: shortSymbol(peek.symbol),
        });
      }

      // Somente alertas B3 entram aqui (o HMAC já foi verificado acima).
      const b3Ticker = /^(WIN|WDO)[A-Z0-9]*$/i.test(String(peek?.symbol ?? ''));
      const isB3 = peek?.market === 'B3' || peek?.exchange === 'B3' || isB3Symbol(peek?.symbol) || b3Ticker;
      if (!isB3) {
        return respond({ status: 'ignored', reason: 'unsupported_market', mode: 'signal_only' }, 400, corsHeaders, {
          outcome: 'rejected', reason: 'unsupported_market', symbol: shortSymbol(peek.symbol),
        });
      }

      const data = peek as B3WebhookPayload;
      const checked = validateB3Alert({
        action: String(data.action ?? ''), symbol: String(data.symbol ?? ''), price: Number(data.price),
        confidence: Number(data.confidence), qty: Number(data.qty),
        atr: Number(data.atr), rsi: Number(data.rsi),
        stop_loss: Number(data.stop_loss), take_profit: Number(data.take_profit),
        leverage: Number(data.leverage), market: 'B3', exchange: 'B3',
      }, new Date(now()));
      if (!checked.ok) {
        return respond({ status: 'ignored', reason: checked.reason, mode: 'signal_only' }, 200, corsHeaders, {
          outcome: 'ignored', reason: checked.reason, symbol: shortSymbol(data.symbol),
        });
      }
      const alert = checked.alert;
      const signalKey = `B3:${alert.symbol}:${alert.side}`;
      if (!canExecute(signalKey, now())) {
        return respond({ status: 'ignored', reason: 'duplicate', mode: 'signal_only' }, 200, corsHeaders, {
          outcome: 'ignored', reason: 'duplicate', symbol: alert.symbol, side: alert.side,
        });
      }
      const at = new Date(now());
      const eventId = await b3EventId(body);
      const { error: signalError } = await deps.insertSignal({
        ...b3SignalRow(alert, 'tradingview-webhook', at), id: eventId,
      });
      if (signalError?.code === '23505') {
        return respond({ status: 'ignored', reason: 'duplicate', mode: 'signal_only' }, 200, corsHeaders, {
          outcome: 'ignored', reason: 'duplicate', symbol: alert.symbol, side: alert.side, eventId,
        });
      }
      if (signalError) throw signalError;
      const { error: tickError } = await deps.insertTick(b3TickRow(alert, at));
      if (tickError) {
        errorLog(JSON.stringify({ event: 'b3_webhook', outcome: 'tick_persist_failed', symbol: alert.symbol }));
      }
      try { log(`✅ B3 signal registrado: ${describeB3Alert(alert)} (sem ordem)`); } catch { /* ignora */ }
      if (deps.push) {
        try {
          const sideLabel = alert.side === 'BUY' ? 'compra' : 'venda';
          await deps.push({
            title: `Sinal B3 · ${alert.symbol} ${sideLabel}`,
            body: `${describeB3Alert(alert)} · paper, sem ordem real`,
            tag: `b3-signal-${eventId}`,
            url: '/',
          });
        } catch {
          errorLog(JSON.stringify({ event: 'b3_webhook', outcome: 'push_failed', symbol: alert.symbol }));
        }
      }
      return respond({ status: 'recorded', mode: 'signal_only', symbol: alert.symbol, side: alert.side }, 200, corsHeaders, {
        outcome: 'recorded',
        reason: tickError ? 'tick_persist_failed' : null,
        symbol: alert.symbol, side: alert.side, eventId, at,
      });
    } catch {
      errorLog(JSON.stringify({ event: 'b3_webhook', outcome: 'error', reason: 'processing_failed' }));
      return respond({ status: 'error', message: 'Não foi possível processar o alerta' }, 500, corsHeaders, {
        outcome: 'error', reason: 'processing_failed',
      });
    }
  };
}
