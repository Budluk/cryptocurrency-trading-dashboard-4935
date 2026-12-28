import { verifyB3Signature, b3EventId } from './b3Authentication.ts';
import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import { checkRateLimit, createRateLimitResponse, getClientIdentifier } from '../_shared/rateLimit.ts';
import { b3SignalRow, b3TickRow, describeB3Alert, validateB3Alert } from '../_shared/b3Signals.ts';
import { isB3Symbol } from '../_shared/exchangeRegistry.ts';
import { guardCors } from '../_shared/cors.ts';

// Webhook de sinais B3 (canal signal_only). O caminho legado da TradingView
// (HMAC sem timestamp, TRADINGVIEW_ENABLE_LIVE e place_order) foi aposentado:
// aqui nenhum alerta vira ordem — só grava b3_signals/b3_ticks.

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

const json = (body: unknown, status: number, headers: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });

// Proteção contra sinais duplicados no mesmo isolate (o id determinístico do
// evento também rejeita duplicatas no banco, inclusive entre instâncias).
const recentSignals = new Map<string, number>();

function canExecute(key: string, cooldownMs: number = 5000): boolean {
  const now = Date.now();
  const last = recentSignals.get(key) || 0;
  if (now - last < cooldownMs) return false;
  recentSignals.set(key, now);
  return true;
}

Deno.serve(async (req) => {
  const guard = guardCors(req);
  const corsHeaders = guard.headers;
  if (guard.response) return guard.response;

  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { ...corsHeaders, Allow: 'POST' } });

  // Rate limiting: 30 req/min per client (IP/API key/user)
  const rateLimitResult = await checkRateLimit(getClientIdentifier(req), { maxRequests: 30, windowMs: 60_000 });
  if (!rateLimitResult.allowed) {
    return createRateLimitResponse(rateLimitResult, corsHeaders);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, supabaseKey);

  try {
    const body = await req.text();
    if (new TextEncoder().encode(body).length > 8192) return new Response(null, { status: 413, headers: corsHeaders });
    let peek: Record<string, unknown>;
    try {
      const parsed = JSON.parse(body);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      peek = parsed;
    } catch { return json({ error: 'Invalid JSON' }, 400, corsHeaders); }

    // Autenticação única: HMAC-SHA256 v1 (timestamp.corpo) com B3_WEBHOOK_SECRET.
    const webhookSecret = Deno.env.get('B3_WEBHOOK_SECRET');
    if (!webhookSecret) {
      console.error('B3_WEBHOOK_SECRET not configured - rejecting request');
      return json({ error: 'Webhook authentication not configured' }, 503, corsHeaders);
    }

    const signature = req.headers.get('X-B3-Signature');
    if (!signature) {
      console.error('Missing webhook signature');
      return json({ error: 'Missing signature' }, 401, corsHeaders);
    }

    const isValid = await verifyB3Signature(body, signature, req.headers.get('X-B3-Timestamp'), webhookSecret);
    if (!isValid) {
      console.error('Invalid webhook signature');
      return json({ error: 'Invalid signature' }, 401, corsHeaders);
    }

    // Somente alertas B3 entram aqui (o HMAC já foi verificado acima).
    const b3Ticker = /^(WIN|WDO)[A-Z0-9]*$/i.test(String(peek?.symbol ?? ''));
    const isB3 = peek?.market === 'B3' || peek?.exchange === 'B3' || isB3Symbol(peek?.symbol) || b3Ticker;
    if (!isB3) {
      return json({ status: 'ignored', reason: 'unsupported_market', mode: 'signal_only' }, 400, corsHeaders);
    }

    const data = peek as B3WebhookPayload;
    const checked = validateB3Alert({
      action: String(data.action ?? ''), symbol: String(data.symbol ?? ''), price: Number(data.price),
      confidence: Number(data.confidence), qty: Number(data.qty),
      atr: Number(data.atr), rsi: Number(data.rsi),
      stop_loss: Number(data.stop_loss), take_profit: Number(data.take_profit),
      leverage: Number(data.leverage), market: 'B3', exchange: 'B3',
    });
    if (!checked.ok) {
      return json({ status: 'ignored', reason: checked.reason, mode: 'signal_only' }, 200, corsHeaders);
    }
    const alert = checked.alert;
    const signalKey = `B3:${alert.symbol}:${alert.side}`;
    if (!canExecute(signalKey, 5000)) {
      return json({ status: 'ignored', reason: 'duplicate', mode: 'signal_only' }, 200, corsHeaders);
    }
    const now = new Date();
    const { error: signalError } = await supabase.from('b3_signals').insert({
      ...b3SignalRow(alert, 'tradingview-webhook', now), id: await b3EventId(body),
    });
    if (signalError?.code === '23505') {
      return json({ status: 'ignored', reason: 'duplicate', mode: 'signal_only' }, 200, corsHeaders);
    }
    if (signalError) throw signalError;
    const { error: tickError } = await supabase.from('b3_ticks').insert(b3TickRow(alert, now));
    if (tickError) console.error('B3 tick persistence failed');
    console.log(`✅ B3 signal registrado: ${describeB3Alert(alert)} (sem ordem)`);
    return json({ status: 'recorded', mode: 'signal_only', symbol: alert.symbol, side: alert.side }, 200, corsHeaders);
  } catch {
    console.error('Webhook processing failed');
    return json({ status: 'error', message: 'Não foi possível processar o alerta' }, 500, corsHeaders);
  }
});
