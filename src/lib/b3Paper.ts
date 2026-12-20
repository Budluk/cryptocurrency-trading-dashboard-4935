/**
 * Simulação local dos sinais B3 (mini índice e mini dólar).
 *
 * Nada aqui envia ordem, chama a corretora ou grava no Supabase: o sinal
 * pré-entrada só vira uma entrada paper depois da confirmação do usuário, e o
 * registro fica apenas neste navegador, separado do ledger demo em USDT.
 */

import { B3_ASSETS, B3Asset, activeContract, isB3SessionOpen, pointsAndValue } from './b3Contracts';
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
  /** Sinal do Supabase que originou a simulacao (quando disponivel). */
  signalId?: string;
  /** Verdadeiro quando o registro existe em b3_paper_trades (na conta do usuario). */
  savedToAccount?: boolean;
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
  /** Preenchido só quando a simulação é encerrada com um preço de saída. */
  closedAt?: string;
  exitPrice?: number;
  outcome?: B3SimulationOutcome;
  resultPoints?: number;
  resultBrl?: number;
};

export type B3SimulationOutcome = 'target' | 'stop' | 'manual';

export type B3SimulationResult = {
  points: number;
  brl: number;
  riskBrl: number | null;
  rr: number | null;
  outcome: B3SimulationOutcome;
};

export type B3SimulationStats = {
  closed: number;
  wins: number;
  losses: number;
  breakEven: number;
  winRate: number | null;
  netBrl: number;
  avgBrl: number | null;
  avgRr: number | null;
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
  const optionalNumber = (value: unknown) => value === undefined || (typeof value === 'number' && Number.isFinite(value));
  return (
    typeof r.id === 'string' &&
    (r.signalId === undefined || typeof r.signalId === 'string') &&
    (r.savedToAccount === undefined || typeof r.savedToAccount === 'boolean') &&
    (r.asset === 'WIN' || r.asset === 'WDO') &&
    typeof r.symbol === 'string' &&
    (r.side === 'BUY' || r.side === 'SELL') &&
    typeof r.entryPrice === 'number' && Number.isFinite(r.entryPrice) && r.entryPrice > 0 &&
    typeof r.confidence === 'number' &&
    typeof r.contracts === 'number' && Number.isInteger(r.contracts) && r.contracts > 0 &&
    typeof r.openedAt === 'string' &&
    typeof r.signalAt === 'string' &&
    (r.stopLoss === null || typeof r.stopLoss === 'number') &&
    (r.takeProfit === null || typeof r.takeProfit === 'number') &&
    (r.closedAt === undefined || typeof r.closedAt === 'string') &&
    optionalNumber(r.exitPrice) &&
    optionalNumber(r.resultPoints) &&
    optionalNumber(r.resultBrl) &&
    (r.outcome === undefined || r.outcome === 'target' || r.outcome === 'stop' || r.outcome === 'manual')
  );
};

/** 0,5% do capital por trade e stop máximo de 0,5% do preço (regra do app). */
export const B3_RISK_PER_TRADE = 0.005;
export const B3_MAX_STOP_PCT = 0.005;
export const B3_MAX_CONTRACTS = 20;

export type B3ContractSizing = {
  riskBudgetBrl: number;
  riskPerContractBrl: number | null;
  contracts: number;
  capped: boolean;
  stopPct: number | null;
  stopTooWide: boolean;
};

/**
 * Contratos que cabem no orçamento de risco (0,5% do capital), arredondando
 * para baixo e garantindo pelo menos 1. Sem stop, mantém 1 contrato.
 */
export function b3ContractSizing(
  asset: B3Asset,
  entryPrice: number,
  stopLoss: number | null,
  capital: number,
): B3ContractSizing | null {
  if (!isValidPrice(entryPrice) || !Number.isFinite(capital) || capital <= 0) return null;
  const riskBudgetBrl = capital * B3_RISK_PER_TRADE;
  const stopPct = stopLoss != null ? Math.abs(entryPrice - stopLoss) / entryPrice : null;

  if (stopLoss == null) {
    return { riskBudgetBrl, riskPerContractBrl: null, contracts: 1, capped: false, stopPct, stopTooWide: false };
  }

  const riskPerContractBrl = Math.abs(entryPrice - stopLoss) * B3_ASSETS[asset].pointValue;
  if (!(riskPerContractBrl > 0)) return null;

  const raw = Math.floor(riskBudgetBrl / riskPerContractBrl);
  const contracts = Math.min(Math.max(1, raw), B3_MAX_CONTRACTS);
  return {
    riskBudgetBrl,
    riskPerContractBrl,
    contracts,
    capped: raw > B3_MAX_CONTRACTS,
    stopPct,
    stopTooWide: (stopPct ?? 0) > B3_MAX_STOP_PCT,
  };
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Resultado de fechar a simulação no preço informado, em pontos e reais.
 * Stop tem prioridade sobre alvo quando os dois são atingidos.
 */
export function b3SimulationResult(
  simulation: Pick<B3PaperSimulation, 'asset' | 'side' | 'entryPrice' | 'contracts' | 'stopLoss' | 'takeProfit'>,
  exitPrice: number,
): B3SimulationResult | null {
  if (!isValidPrice(exitPrice) || !isValidPrice(simulation.entryPrice)) return null;
  const direction = simulation.side === 'BUY' ? 1 : -1;
  const points = (exitPrice - simulation.entryPrice) * direction;
  const brl = points * B3_ASSETS[simulation.asset].pointValue * simulation.contracts;
  const riskBrl = simulation.stopLoss != null
    ? Math.abs(simulation.entryPrice - simulation.stopLoss) * B3_ASSETS[simulation.asset].pointValue * simulation.contracts
    : null;
  const rr = riskBrl && riskBrl > 0 ? brl / riskBrl : null;

  const hitStop = simulation.stopLoss != null &&
    (simulation.side === 'BUY' ? exitPrice <= simulation.stopLoss : exitPrice >= simulation.stopLoss);
  const hitTarget = simulation.takeProfit != null &&
    (simulation.side === 'BUY' ? exitPrice >= simulation.takeProfit : exitPrice <= simulation.takeProfit);

  return {
    points: round2(points),
    brl: round2(brl),
    riskBrl: riskBrl != null ? round2(riskBrl) : null,
    rr: rr != null ? round2(rr) : null,
    outcome: hitStop ? 'stop' : hitTarget ? 'target' : 'manual',
  };
}

/** Encerra a simulação com resultado; simulação já encerrada ou preço inválido não muda nada. */
export function closeB3Simulation(
  id: string,
  exitPrice: number,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
  now = new Date(),
): B3PaperSimulation[] {
  const simulations = readB3Simulations(storage);
  const target = simulations.find((simulation) => simulation.id === id);
  if (!target || target.closedAt) return simulations;

  const result = b3SimulationResult(target, exitPrice);
  if (!result) return simulations;

  const next = simulations.map((simulation) => simulation.id === id ? {
    ...simulation,
    closedAt: now.toISOString(),
    exitPrice,
    outcome: result.outcome,
    resultPoints: result.points,
    resultBrl: result.brl,
  } : simulation);
  writeB3Simulations(next, storage ?? safeStorage());
  return next;
}

/** Estatísticas das simulações encerradas (paper, sem custos de corretagem). */
export function b3SimulationStats(simulations: B3PaperSimulation[]): B3SimulationStats {
  const closed = simulations.filter((simulation) => typeof simulation.resultBrl === 'number');
  const results = closed.map((simulation) => simulation.resultBrl as number);
  const wins = results.filter((value) => value > 0).length;
  const losses = results.filter((value) => value < 0).length;
  const netBrl = results.reduce((total, value) => total + value, 0);
  const rrs = closed
    .map((simulation) => b3SimulationResult(simulation, simulation.exitPrice as number)?.rr)
    .filter((value): value is number => typeof value === 'number');
  return {
    closed: closed.length,
    wins,
    losses,
    breakEven: closed.length - wins - losses,
    winRate: closed.length > 0 ? wins / closed.length : null,
    netBrl: round2(netBrl),
    avgBrl: closed.length > 0 ? round2(netBrl / closed.length) : null,
    avgRr: rrs.length > 0 ? round2(rrs.reduce((total, value) => total + value, 0) / rrs.length) : null,
  };
}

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
