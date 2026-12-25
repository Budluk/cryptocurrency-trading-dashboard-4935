import { supabase } from '@/integrations/supabase/client';
import type { B3PaperSimulation, B3SimulationOutcome, B3SimulationResult } from './b3Paper';

/** Linha crua de `public.b3_paper_trades` (snake_case vindo do PostgREST). */
export type B3PaperTradeRow = {
  id: string;
  signal_id: string | null;
  asset: string;
  symbol: string;
  side: string;
  entry_price: number;
  stop_loss: number | null;
  take_profit: number | null;
  confidence: number;
  contracts: number;
  opened_at: string;
  signal_at: string;
  closed_at: string | null;
  exit_price: number | null;
  result_points: number | null;
  result_brl: number | null;
  outcome: string | null;
  /** Colunas opcionais do detalhamento (migracao b3_paper_trade_costs). */
  strategy?: string | null;
  gross_brl?: number | null;
  fees_brl?: number | null;
  ir_brl?: number | null;
};

const asFiniteNumber = (value: unknown): number | undefined => {
  if (value == null) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const asOutcome = (value: string | null): B3SimulationOutcome | undefined =>
  value === 'target' || value === 'stop' || value === 'manual' ? value : undefined;

/** Converte a linha do banco para o mesmo formato usado no painel/localStorage. */
export function mapB3PaperTradeRow(row: B3PaperTradeRow): B3PaperSimulation {
  if (row.asset !== 'WIN' && row.asset !== 'WDO') {
    throw new Error(`Ativo B3 inválido no registro: ${row.asset}`);
  }
  if (row.side !== 'BUY' && row.side !== 'SELL') {
    throw new Error(`Lado inválido no registro B3: ${row.side}`);
  }
  const simulation: B3PaperSimulation = {
    id: row.id,
    asset: row.asset,
    symbol: row.symbol,
    side: row.side,
    entryPrice: Number(row.entry_price),
    stopLoss: row.stop_loss == null ? null : Number(row.stop_loss),
    takeProfit: row.take_profit == null ? null : Number(row.take_profit),
    confidence: Number(row.confidence),
    contracts: Number(row.contracts),
    openedAt: row.opened_at,
    signalAt: row.signal_at,
    savedToAccount: true,
  };
  if (row.signal_id) simulation.signalId = row.signal_id;
  if (typeof row.strategy === 'string' && row.strategy.trim()) simulation.strategy = row.strategy.trim();
  if (row.closed_at) {
    simulation.closedAt = row.closed_at;
    if (row.exit_price != null) simulation.exitPrice = Number(row.exit_price);
    const outcome = asOutcome(row.outcome);
    if (outcome) simulation.outcome = outcome;
    if (row.result_points != null) simulation.resultPoints = Number(row.result_points);
    if (row.result_brl != null) simulation.resultBrl = Number(row.result_brl);
    const gross = asFiniteNumber(row.gross_brl);
    const fees = asFiniteNumber(row.fees_brl);
    const ir = asFiniteNumber(row.ir_brl);
    if (gross != null) simulation.grossBrl = gross;
    if (fees != null) simulation.feesBrl = fees;
    if (ir != null) simulation.irBrl = ir;
  }
  return simulation;
}

/** Simulações do usuário logado, da mais antiga para a mais recente. */
export async function listB3PaperTrades(limit = 200): Promise<B3PaperSimulation[]> {
  const { data, error } = await supabase
    .from('b3_paper_trades')
    .select('*')
    .order('opened_at', { ascending: true })
    .limit(limit);
  if (error) throw error;
  return (data ?? []).map((row) => mapB3PaperTradeRow(row));
}

/**
 * Marca o sinal como consumido de forma atômica no servidor.
 * Retorna `false` quando outra simulação já usou o mesmo sinal.
 */
export async function claimB3Signal(signalId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('b3_claim_signal', { p_signal_id: signalId });
  if (error) throw error;
  return data === true;
}

/** Grava a simulação confirmada e devolve o registro com o id do servidor. */
export async function insertB3PaperTrade(
  simulation: B3PaperSimulation,
  signalId?: string,
): Promise<B3PaperSimulation> {
  const { data, error } = await supabase
    .from('b3_paper_trades')
    .insert({
      signal_id: signalId ?? simulation.signalId ?? null,
      asset: simulation.asset,
      symbol: simulation.symbol,
      side: simulation.side,
      entry_price: simulation.entryPrice,
      stop_loss: simulation.stopLoss,
      take_profit: simulation.takeProfit,
      confidence: simulation.confidence,
      contracts: simulation.contracts,
      opened_at: simulation.openedAt,
      signal_at: simulation.signalAt,
      strategy: simulation.strategy ?? null,
    })
    .select('*')
    .single();
  if (error) throw error;
  return mapB3PaperTradeRow(data);
}

/** Encerra a simulação no servidor com o resultado calculado no painel. */
export async function closeB3PaperTrade(
  id: string,
  exitPrice: number,
  result: B3SimulationResult,
  closedAt: string,
): Promise<void> {
  const { data, error } = await supabase
    .from('b3_paper_trades')
    .update({
      closed_at: closedAt,
      exit_price: exitPrice,
      result_points: result.points,
      result_brl: result.brl,
      outcome: result.outcome,
      gross_brl: result.grossBrl,
      fees_brl: result.feesBrl,
      ir_brl: result.irBrl,
    })
    .eq('id', id)
    .select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('Simulação não encontrada para encerrar.');
}

/** Remove a simulação do servidor (descartar sem resultado). */
export async function deleteB3PaperTrade(id: string): Promise<void> {
  const { data, error } = await supabase
    .from('b3_paper_trades')
    .delete()
    .eq('id', id)
    .select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('Simulação não encontrada para remover.');
}
