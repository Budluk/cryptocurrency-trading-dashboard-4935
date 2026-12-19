import { supabase } from '@/integrations/supabase/client';

export interface ExchangeResponse<T = Record<string, unknown>> {
  ok: boolean;
  data?: T;
  error?: string;
}

/**
 * Chamada centralizada ao roteador multi-exchange hospedado em bybit-trading.
 * O painel usa somente dry_run=true; ordens reais exigem token assinado no
 * servidor e não são disparadas por esta UI.
 */
export async function invokeExchange<T = Record<string, unknown>>(
  action: string,
  params: Record<string, unknown> = {},
): Promise<ExchangeResponse<T>> {
  try {
    const { data, error } = await supabase.functions.invoke('bybit-trading', {
      body: { action, params: { ...params, dry_run: true } },
    });
    if (error) {
      // A edge function devolve { success:false, error } com status 4xx/5xx;
      // aproveita a mensagem em português em vez do texto genérico do cliente.
      const context = (error as { context?: { json?: () => Promise<unknown> } }).context;
      if (context && typeof context.json === 'function') {
        try {
          const body = await context.json() as { error?: unknown } | null;
          if (body && typeof body.error === 'string' && body.error) return { ok: false, error: body.error };
        } catch {
          // corpo indisponível: mantém a mensagem original
        }
      }
      return { ok: false, error: error.message };
    }
    const payload = data as { success?: boolean; data?: T; error?: string } | undefined;
    if (payload && payload.success === false) return { ok: false, error: payload.error || 'Falha na exchange' };
    const inner = payload?.data as { data?: T } | undefined;
    return { ok: true, data: (inner?.data ?? payload?.data) as T };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Erro desconhecido' };
  }
}
