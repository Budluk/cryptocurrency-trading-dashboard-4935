/**
 * Simulação local dos sinais B3 (mini índice e mini dólar).
 *
 * Nada aqui envia ordem, chama a corretora ou grava no Supabase: o sinal
 * pré-entrada só vira uma entrada paper depois da confirmação do usuário, e o
 * registro fica apenas neste navegador, separado do ledger demo em USDT.
 */

import { B3Asset, activeContract, isB3SessionOpen, pointsAndValue } from './b3Contracts';
import { signalFreshness } from './dataFreshness';

export const B3_PAPER_STORAGE_KEY = 'b3-paper-simulations';
export const B3_MIN_CONFIDENCE = 80;
const MAX_SIMULATIONS = 20;

export type B3SignalLike = {
  symbol: string;
  side: string;
  price: number;
  confidence: number;
  stop_loss: number | null;
  take_profit: number | null;
  created_at: string;
};

export type B3PaperSimulation = {
  id: string;
  asset: B3Asset;
  symbol: string;
  side: 'BUY' | 'SELL';
  entryPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  confidence: number;
  contracts: number;
  openedAt: string;
  signalAt: string;
};

export type B3SimulationPreview = {
  asset: B3Asset;
  symbol: string;
  side: 'BUY' | 'SELL';
  contracts: number;
  entryPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  signalAt: string;
  stop: { points: number; brl: number } | null;
  target: { points: number; brl: number } | null;
  riskBrl: number | null;
  rewardBrl: number | null;
  rr: number | null;
  confidence: number;
};

export type B3SimulationGate =
  | { allowed: true; preview: B3SimulationPreview }
  | { allowed: false; reason: string };

const isValidPrice = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/**
 * Valida o sinal e calcula entrada, stop, alvo e risco em reais por contrato.
 * Retorna `null` quando o sinal não descreve uma operação coerente.
 */
export function b3SimulationPreview(
  asset: B3Asset,
  signal: B3SignalLike | undefined,
  contracts = 1,
): B3SimulationPreview | null {
  if (!signal || (signal.side !== 'BUY' && signal.side !== 'SELL')) return null;
  if (!isValidPrice(signal.price)) return null;
  if (!Number.isInteger(contracts) || contracts < 1) return null;
  if (!Number.isFinite(signal.confidence) || signal.confidence < B3_MIN_CONFIDENCE) return null;

  if (signal.stop_loss != null) {
    if (!isValidPrice(signal.stop_loss)) return null;
    const wrongSide = signal.side === 'BUY' ? signal.stop_loss >= signal.price : signal.stop_loss <= signal.price;
    if (wrongSide) return null;
  }
  if (signal.take_profit != null) {
    if (!isValidPrice(signal.take_profit)) return null;
    const wrongSide = signal.side === 'BUY' ? signal.take_profit <= signal.price : signal.take_profit >= signal.price;
    if (wrongSide) return null;
  }

  const stop = signal.stop_loss != null ? pointsAndValue(asset, signal.price, signal.stop_loss) : null;
  const target = signal.take_profit != null ? pointsAndValue(asset, signal.price, signal.take_profit) : null;
  const riskBrl = stop ? stop.brl * contracts : null;
  const rewardBrl = target ? target.brl * contracts : null;
  const rr = riskBrl && rewardBrl && riskBrl > 0 ? rewardBrl / riskBrl : null;

  return {
    asset,
    symbol: signal.symbol,
    side: signal.side,
    contracts,
    entryPrice: signal.price,
    stopLoss: signal.stop_loss,
    takeProfit: signal.take_profit,
    signalAt: signal.created_at,
    stop,
    target,
    riskBrl,
    rewardBrl,
    rr,
    confidence: signal.confidence,
  };
}

/**
 * Decide se o sinal pode virar simulação agora: contrato vigente, pregão
 * aberto, sinal recente e preço/stop/alvo coerentes.
 */
export function b3SimulationGate(
  asset: B3Asset,
  signal: B3SignalLike | undefined,
  now = new Date(),
  opts: { unavailable?: boolean; contracts?: number } = {},
): B3SimulationGate {
  if (opts.unavailable) return { allowed: false, reason: 'Atualização indisponível — não use o sinal sem confirmar a origem.' };
  if (!signal) return { allowed: false, reason: 'Aguardando sinal pré-entrada.' };

  const freshness = signalFreshness(signal.created_at, now.getTime());
  if (freshness === 'invalid') return { allowed: false, reason: 'Horário do sinal inválido.' };

  const contract = activeContract(asset, now);
  if (!contract || signal.symbol !== contract) {
    return { allowed: false, reason: `Contrato fora da vigência (atual: ${contract ?? '—'}).` };
  }
  if (!isB3SessionOpen(now)) return { allowed: false, reason: 'Pregão fechado — sinal histórico, não é entrada atual.' };
  if (freshness === 'stale') return { allowed: false, reason: 'Sinal com mais de 5 minutos — preço antigo.' };

  const preview = b3SimulationPreview(asset, signal, opts.contracts ?? 1);
  if (!preview) {
    return { allowed: false, reason: `Sinal incompleto ou incoerente para simular (mínimo ${B3_MIN_CONFIDENCE}% de confiança).` };
  }
  return { allowed: true, preview };
}

const validStored = (row: unknown): row is B3PaperSimulation => {
  if (!row || typeof row !== 'object') return false;
  const r = row as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    (r.asset === 'WIN' || r.asset === 'WDO') &&
    typeof r.symbol === 'string' &&
    (r.side === 'BUY' || r.side === 'SELL') &&
    typeof r.entryPrice === 'number' && Number.isFinite(r.entryPrice) && r.entryPrice > 0 &&
    typeof r.confidence === 'number' &&
    typeof r.contracts === 'number' && Number.isInteger(r.contracts) && r.contracts > 0 &&
    typeof r.openedAt === 'string' &&
    typeof r.signalAt === 'string' &&
    (r.stopLoss === null || typeof r.stopLoss === 'number') &&
    (r.takeProfit === null || typeof r.takeProfit === 'number')
  );
};

/** Lê as simulações locais; um JSON inválido nunca derruba o painel. */
export function readB3Simulations(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): B3PaperSimulation[] {
  if (!storage) return [];
  try {
    const parsed = JSON.parse(storage.getItem(B3_PAPER_STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(validStored).slice(-MAX_SIMULATIONS) : [];
  } catch {
    return [];
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

export function writeB3Simulations(
  simulations: B3PaperSimulation[],
  storage: Pick<Storage, 'setItem'> | undefined = safeStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(B3_PAPER_STORAGE_KEY, JSON.stringify(simulations.slice(-MAX_SIMULATIONS)));
  } catch {
    // Cota cheia ou storage bloqueado: a simulação local simplesmente não persiste.
  }
}

export function newSimulationId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `sim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }
}

export function addB3Simulation(
  simulation: B3PaperSimulation,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): B3PaperSimulation[] {
  const next = [...readB3Simulations(storage), simulation].slice(-MAX_SIMULATIONS);
  writeB3Simulations(next, storage ?? safeStorage());
  return next;
}

export function removeB3Simulation(
  id: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): B3PaperSimulation[] {
  const next = readB3Simulations(storage).filter((simulation) => simulation.id !== id);
  writeB3Simulations(next, storage ?? safeStorage());
  return next;
}
