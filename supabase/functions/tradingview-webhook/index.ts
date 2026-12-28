import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.57.4";
import { createTradingViewWebhookHandler } from './handler.ts';
import { sendWebPush, vapidConfigFromEnv, type PushSubscriptionRecord } from '../_shared/webPush.ts';

// Webhook de sinais B3 (canal signal_only). Aceita somente alertas B3
// autenticados com HMAC v1 (X-B3-Timestamp + X-B3-Signature); nunca envia
// ordem. A lógica fica em handler.ts (testada em handler.test.ts com
// dependências injetadas); aqui só conectamos Supabase e variáveis de ambiente.

let cached: SupabaseClient | null = null;

function serviceClient(): SupabaseClient {
  if (cached) return cached;
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new Error('Supabase não configurado');
  cached = createClient(url, key);
  return cached;
}

Deno.serve(createTradingViewWebhookHandler({
  getSecret: () => Deno.env.get('B3_WEBHOOK_SECRET'),
  insertSignal: async (row) => {
    const { error } = await serviceClient().from('b3_signals').insert(row);
    return { error };
  },
  insertTick: async (row) => {
    const { error } = await serviceClient().from('b3_ticks').insert(row);
    return { error };
  },
  // Auditoria best-effort: se a migration b3_webhook_events ainda não foi
  // aplicada, a falha é engolida pelo handler (logada sem dados sensíveis).
  audit: async (event) => {
    await serviceClient().from('b3_webhook_events').insert({
      outcome: event.outcome,
      reason: event.reason ? String(event.reason).slice(0, 120) : null,
      symbol: event.symbol ?? null,
      side: event.side ?? null,
      http_status: event.httpStatus,
      event_id: event.eventId ?? null,
      created_at: (event.at ?? new Date()).toISOString(),
    });
  },
  // Web Push best-effort para o sinal B3 recém-gravado (app fechado). Sem VAPID
  // configurado ou sem a migration push_subscriptions, não faz nada. O payload
  // não carrega segredo; o endpoint da inscrição nunca vai para o log.
  push: async (payload) => {
    const vapid = vapidConfigFromEnv();
    if (!vapid) return;
    const { data, error } = await serviceClient()
      .from('push_subscriptions')
      .select('endpoint, p256dh, auth');
    if (error || !data?.length) return;
    await Promise.allSettled((data as PushSubscriptionRecord[]).map(async (subscription) => {
      try {
        const result = await sendWebPush(subscription, payload, vapid);
        if (result.status === 404 || result.status === 410) {
          // Assinatura expirada/revogada: remove para não tentar de novo.
          await serviceClient().from('push_subscriptions').delete().eq('endpoint', subscription.endpoint);
        }
      } catch {
        console.error(JSON.stringify({ event: 'b3_push', outcome: 'send_failed' }));
      }
    }));
  },
}));
