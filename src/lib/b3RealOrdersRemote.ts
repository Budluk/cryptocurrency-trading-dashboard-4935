import { supabase } from '@/integrations/supabase/client';
import {
  B3_REAL_MIGRATION_PENDING_MESSAGE, EMPTY_B3_BRIDGE_STATUS, isB3RealOrdersUnavailable,
  mapB3BridgeStatusRow, mapB3RealOrderRow,
  type B3BridgeStatus, type B3BridgeStatusRow, type B3RealOrder, type B3RealOrderDraft, type B3RealOrderRow,
} from './b3RealOrders';

const asOrder = (data: unknown): B3RealOrder => {
  const mapped = data && typeof data === 'object' ? mapB3RealOrderRow(data as B3RealOrderRow) : null;
  if (!mapped) throw new Error('O servidor não devolveu a ordem real. Confira se a migration de ordens reais foi aplicada.');
  return mapped;
};

/**
 * Status da ProfitDLL no bridge local (singleton `b3_bridge_status`, id = 1).
 * Leitura restrita a admins por RLS. Qualquer falha vira "sem status" para o
 * painel não quebrar quando a migration ainda não foi aplicada.
 */
export async function fetchB3BridgeStatus(): Promise<B3BridgeStatus> {
  try {
    const { data, error } = await supabase
      .from('b3_bridge_status')
      .select('*')
      .eq('id', 1)
      .maybeSingle();
    if (error || !data) return { ...EMPTY_B3_BRIDGE_STATUS };
    return mapB3BridgeStatusRow(data as unknown as B3BridgeStatusRow);
  } catch {
    return { ...EMPTY_B3_BRIDGE_STATUS };
  }
}

/** Ordens reais do usuário logado (RLS: admin, próprias linhas), da mais recente para a mais antiga. */
export async function listB3RealOrders(limit = 50): Promise<B3RealOrder[]> {
  const { data, error } = await supabase
    .from('b3_real_orders')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  const rows = Array.isArray(data) ? data : [];
  return rows
    .map((row) => mapB3RealOrderRow(row as unknown as B3RealOrderRow))
    .filter((row): row is B3RealOrder => row !== null);
}

/** Cria a ordem real confirmada (RPC reaplica todas as travas de risco no servidor). */
export async function createB3RealOrder(draft: B3RealOrderDraft): Promise<B3RealOrder> {
  const { data, error } = await supabase.rpc('b3_create_real_order', {
    p_mode: draft.mode,
    p_asset: draft.asset,
    p_symbol: draft.symbol,
    p_side: draft.side,
    p_order_type: draft.orderType,
    p_entry_price: draft.entryPrice,
    p_stop_loss: draft.stopLoss,
    p_take_profit: draft.takeProfit as number,
    p_capital: draft.capital,
  });
  if (error) throw error;
  return asOrder(data);
}

/** Cancela manual pendente ou solicita cancelamento ao bridge (ProfitDLL). */
export async function cancelB3RealOrder(orderId: string): Promise<B3RealOrder> {
  const { data, error } = await supabase.rpc('b3_cancel_real_order', { p_order_id: orderId });
  if (error) throw error;
  return asOrder(data);
}

/** Registra a execução informada pelo usuário de um ticket do fluxo assistido manual. */
export async function registerB3ManualFill(orderId: string, fillPrice: number): Promise<B3RealOrder> {
  const { data, error } = await supabase.rpc('b3_register_manual_fill', {
    p_order_id: orderId,
    p_fill_price: fillPrice,
  });
  if (error) throw error;
  return asOrder(data);
}

/** Registra a saída de uma posição real e o resultado bruto calculado no servidor. */
export async function closeB3RealOrder(orderId: string, exitPrice: number): Promise<B3RealOrder> {
  const { data, error } = await supabase.rpc('b3_close_real_order', {
    p_order_id: orderId,
    p_exit_price: exitPrice,
  });
  if (error) throw error;
  return asOrder(data);
}

const asMessage = (error: unknown): string => {
  if (isB3RealOrdersUnavailable(error)) return B3_REAL_MIGRATION_PENDING_MESSAGE;
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String((error as { message?: unknown }).message ?? '').trim();
    if (message) return message.slice(0, 300);
  }
  return 'Não foi possível concluir a operação. Tente novamente.';
};

export const b3RealOrderErrorMessage = (error: unknown): string => asMessage(error);
