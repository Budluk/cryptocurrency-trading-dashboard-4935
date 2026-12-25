/**
 * Simulação local dos sinais B3 (mini índice e mini dólar).
 *
 * Nada aqui envia ordem, chama a corretora ou grava no Supabase: o sinal
 * pré-entrada só vira uma entrada paper depois da confirmação do usuário, e o
 * registro fica apenas neste navegador, separado do ledger demo em USDT.
 */

import {
  B3_ASSETS, B3Asset, activeContract, b3BrtMinuteOfDay, b3SessionBounds, isB3HolidayEve, isB3SessionOpen,
  pointsAndValue, roundToB3Tick,
} from './b3Contracts';
import { signalFreshness } from './dataFreshness';

export const B3_PAPER_STORAGE_KEY = 'b3-paper-simulations';
export const B3_MIN_CONFIDENCE = 80;
const MAX_SIMULATIONS = 20;

/**
 * Custos estimados do paper B3 (valores de referência; confira a tabela
 * vigente da B3 e da sua corretora). O slippage de 1 tick por lado é aplicado
 * no preço de entrada/saída; emolumentos e IR entram no resultado líquido.
 */
export const B3_TRADING_COSTS = {
  emolumentsPerContractSide: { WIN: 0.25, WDO: 0.2 } as Record<B3Asset, number>,
  brokeragePerContractSide: 0,
  slippageTicks: 1,
  irRateDayTrade: 0.2,
} as const;

export type B3CostBreakdown = {
  emolumentsBrl: number;
  brokerageBrl: number;
  feesBrl: number;
  irBrl: number;
  netBrl: number;
};

const validPrice = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Preço preenchido com slippage adverso de N ticks na entrada ou na saída. */
export function b3AdverseFill(
  asset: B3Asset,
  side: 'BUY' | 'SELL',
  price: number,
  action: 'entry' | 'exit',
  ticks: number = B3_TRADING_COSTS.slippageTicks,
): number {
  if (!validPrice(price)) return price;
  const step = B3_ASSETS[asset].tick * Math.max(0, ticks);
  const adverseUp = (action === 'entry' && side === 'BUY') || (action === 'exit' && side === 'SELL');
  return roundToB3Tick(asset, adverseUp ? price + step : price - step);
}

/** Emolumentos B3 (dois lados) + corretagem + IR day trade de 20% sobre ganho positivo. */
export function b3TradeCosts(asset: B3Asset, contracts: number, grossBrl: number): B3CostBreakdown {
  const n = Number.isFinite(contracts) && contracts > 0 ? contracts : 1;
  const emolumentsBrl = round2(B3_TRADING_COSTS.emolumentsPerContractSide[asset] * n * 2);
  const brokerageBrl = round2(B3_TRADING_COSTS.brokeragePerContractSide * n * 2);
  const feesBrl = round2(emolumentsBrl + brokerageBrl);
  const irBrl = round2(Math.max(0, grossBrl - feesBrl) * B3_TRADING_COSTS.irRateDayTrade);
  const netBrl = round2(grossBrl - feesBrl - irBrl);
  return { emolumentsBrl, brokerageBrl, feesBrl, irBrl, netBrl };
}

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
  /** Estratégia de origem (opcional; registros antigos ficam como "manual"). */
  strategy?: string;
  /** Preenchido só quando a simulação é encerrada com um preço de saída. */
  closedAt?: string;
  exitPrice?: number;
  outcome?: B3SimulationOutcome;
  resultPoints?: number;
  /** Resultado líquido (após slippage de saída, emolumentos e IR) em reais. */
  resultBrl?: number;
  /** Detalhamento opcional do resultado líquido (espelho local; o servidor não guarda). */
  grossBrl?: number;
  feesBrl?: number;
  irBrl?: number;
};

export type B3SimulationOutcome = 'target' | 'stop' | 'manual';

export type B3SimulationResult = {
  /** Pontos após o slippage adverso de saída. */
  points: number;
  /** Resultado líquido em reais (bruto - emolumentos/corretagem - IR). */
  brl: number;
  grossBrl: number;
  feesBrl: number;
  irBrl: number;
  exitFillPrice: number;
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
  grossBrl: number;
  feesBrl: number;
  irBrl: number;
  avgBrl: number | null;
  avgRr: number | null;
  profitFactor: number | null;
  expectancyBrl: number | null;
  maxDrawdownBrl: number;
  worstBrl: number;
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
 * aberto, sinal recente, preço/stop/alvo coerentes e limites do paper.
 */
export function b3SimulationGate(
  asset: B3Asset,
  signal: B3SignalLike | undefined,
  now = new Date(),
  opts: {
    unavailable?: boolean;
    contracts?: number;
    /** Simulações já existentes (conta + espelho local) para os limites diários. */
    simulations?: B3PaperSimulation[];
    /** Capital em reais usado no limite de perda diária (-2%). */
    capital?: number;
  } = {},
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
  if (opts.simulations) {
    const limits = b3PaperLimits(asset, opts.simulations, opts.capital ?? 0, now);
    if (!limits.allowed) return { allowed: false, reason: limits.reason ?? 'Limite do paper B3 atingido.' };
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
    (r.strategy === undefined || typeof r.strategy === 'string') &&
    typeof r.signalAt === 'string' &&
    (r.stopLoss === null || typeof r.stopLoss === 'number') &&
    (r.takeProfit === null || typeof r.takeProfit === 'number') &&
    (r.closedAt === undefined || typeof r.closedAt === 'string') &&
    optionalNumber(r.exitPrice) &&
    optionalNumber(r.resultPoints) &&
    optionalNumber(r.resultBrl) &&
    optionalNumber(r.grossBrl) &&
    optionalNumber(r.feesBrl) &&
    optionalNumber(r.irBrl) &&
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

/** Limites do paper B3 (espelham as regras de risco do robô; só simulação). */
export const B3_PAPER_LIMITS = {
  maxDailyLossPct: 2,
  maxDailyTrades: 20,
  maxOpenPositions: 5,
  killLosses: 3,
  killPauseHours: 3,
  blacklistStops: 3,
  blacklistWinRate: 0.35,
  blacklistMinTrades: 5,
  /** Horas UTC com baixa liquidez (13 UTC = 10h BRT, dentro do pregão). */
  blockedUtcHours: [0, 13, 21] as const,
  /** Primeiros e últimos minutos do pregão (formação de preço/leilão). */
  firstMinutesBlocked: 5,
  lastMinutesBlocked: 5,
  /** Cooldown após stop no mesmo ativo. */
  stopCooldownMinutes: 15,
} as const;

export type B3PaperLimitStatus = {
  allowed: boolean;
  reason?: string;
  dailyPnlBrl: number;
  dailyPnlPct: number;
  tradesToday: number;
  openPositions: number;
  openForAsset: number;
  consecutiveLosses: number;
  killUntil: string | null;
  blacklisted: boolean;
  cooldownUntil: string | null;
  holidayEve: boolean;
};

const BRT_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' });
const BRT_HOUR = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hourCycle: 'h23' });

/** Dia civil de Brasília (YYYY-MM-DD) de um horário ISO ou Date. */
function b3BrtDay(value: string | Date): string | null {
  const date = typeof value === 'string' ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? null : BRT_DAY.format(date);
}

/**
 * Limites do paper B3 para abrir uma nova simulação agora:
 * - janela de horário bloqueada (horas UTC de baixa liquidez; 13 UTC = 10h BRT);
 * - perda diária de 2% do capital (bloqueia até o próximo dia BRT);
 * - kill switch: pausa de 3h após 3 perdas seguidas;
 * - blacklist do ativo: 3 stops seguidos ou taxa de acerto < 35% (mín. 5 trades);
 * - uma simulação aberta por ativo, teto de 5 posições e 20 trades por dia.
 * Tudo é derivado apenas das simulações paper; nada é enviado à corretora.
 */
export function b3PaperLimits(
  asset: B3Asset,
  simulations: B3PaperSimulation[],
  capital: number,
  now = new Date(),
): B3PaperLimitStatus {
  const today = b3BrtDay(now);
  const nowMs = now.getTime();
  const validCapital = Number.isFinite(capital) && capital > 0 ? capital : 0;

  const tradesToday = simulations.filter((simulation) => b3BrtDay(simulation.openedAt) === today).length;
  const open = simulations.filter((simulation) => !simulation.closedAt);
  const openPositions = open.length;
  const openForAsset = open.filter((simulation) => simulation.asset === asset).length;

  const closed = simulations
    .filter((simulation) =>
      typeof simulation.resultBrl === 'number' &&
      typeof simulation.closedAt === 'string' &&
      b3BrtDay(simulation.closedAt) !== null)
    .sort((a, b) => Date.parse(a.closedAt as string) - Date.parse(b.closedAt as string));

  const dailyPnlBrl = round2(
    closed
      .filter((simulation) => b3BrtDay(simulation.closedAt as string) === today)
      .reduce((total, simulation) => total + (simulation.resultBrl as number), 0),
  );
  const dailyPnlPct = validCapital > 0 ? (dailyPnlBrl / validCapital) * 100 : 0;

  let consecutiveLosses = 0;
  for (let i = closed.length - 1; i >= 0 && (closed[i].resultBrl as number) < 0; i -= 1) {
    consecutiveLosses += 1;
  }
  const lastCloseMs = closed.length > 0 ? Date.parse(closed[closed.length - 1].closedAt as string) : NaN;
  const pauseMs = B3_PAPER_LIMITS.killPauseHours * 3_600_000;
  const killStreak = consecutiveLosses >= B3_PAPER_LIMITS.killLosses && Number.isFinite(lastCloseMs);
  const killUntilMs = killStreak ? lastCloseMs + pauseMs : NaN;
  const killActive = killStreak && nowMs < killUntilMs;
  const killUntil = Number.isFinite(killUntilMs) ? new Date(killUntilMs).toISOString() : null;

  const assetClosed = closed.filter((simulation) => simulation.asset === asset);
  let trailingStops = 0;
  for (let i = assetClosed.length - 1; i >= 0 && assetClosed[i].outcome === 'stop'; i -= 1) {
    trailingStops += 1;
  }
  const wins = assetClosed.filter((simulation) => (simulation.resultBrl as number) > 0).length;
  const winRate = assetClosed.length > 0 ? wins / assetClosed.length : 1;
  const assetClosedToday = assetClosed.some((simulation) => b3BrtDay(simulation.closedAt as string) === today);
  const blacklisted = assetClosedToday && (
    trailingStops >= B3_PAPER_LIMITS.blacklistStops ||
    (assetClosed.length >= B3_PAPER_LIMITS.blacklistMinTrades && winRate < B3_PAPER_LIMITS.blacklistWinRate)
  );

  // Cooldown pós-stop no mesmo ativo (15 min após o último stop).
  const lastAssetStop = [...assetClosed].reverse().find((simulation) => simulation.outcome === 'stop');
  const lastStopMs = lastAssetStop?.closedAt ? Date.parse(lastAssetStop.closedAt as string) : NaN;
  const cooldownMs = B3_PAPER_LIMITS.stopCooldownMinutes * 60_000;
  const cooldownUntilMs = Number.isFinite(lastStopMs) && nowMs >= lastStopMs && nowMs < lastStopMs + cooldownMs
    ? lastStopMs + cooldownMs
    : NaN;
  const cooldownUntil = Number.isFinite(cooldownUntilMs) ? new Date(cooldownUntilMs).toISOString() : null;

  const day = today ?? '';
  const bounds = b3SessionBounds(day);
  const minuteOfDay = b3BrtMinuteOfDay(now);
  const holidayEve = isB3HolidayEve(day);

  const status = {
    dailyPnlBrl,
    dailyPnlPct,
    tradesToday,
    openPositions,
    openForAsset,
    consecutiveLosses,
    killUntil,
    blacklisted,
    cooldownUntil,
    holidayEve,
  };
  const blocked = (reason: string): B3PaperLimitStatus => ({ allowed: false, reason, ...status });
  const hhmm = (ms: number) => new Date(ms).toLocaleTimeString('pt-BR', {
    timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit',
  });

  if ((B3_PAPER_LIMITS.blockedUtcHours as readonly number[]).includes(now.getUTCHours())) {
    const brtHour = Number(BRT_HOUR.format(now));
    return blocked(`Horário bloqueado (${brtHour}h BRT): janela de baixa liquidez do robô.`);
  }
  if (bounds && minuteOfDay < bounds.start + B3_PAPER_LIMITS.firstMinutesBlocked) {
    return blocked('Primeiros 5 minutos do pregão: formação de preço/leilão — aguarde a abertura estabilizar.');
  }
  if (bounds && minuteOfDay > bounds.end - B3_PAPER_LIMITS.lastMinutesBlocked) {
    return blocked('Últimos 5 minutos do pregão: evitar entrada perto do fechamento.');
  }
  if (holidayEve) {
    return blocked('Véspera de feriado: liquidez reduzida — paper bloqueado hoje.');
  }
  if (validCapital > 0 && dailyPnlBrl <= -(validCapital * B3_PAPER_LIMITS.maxDailyLossPct / 100)) {
    return blocked(
      `Limite de perda diária de ${B3_PAPER_LIMITS.maxDailyLossPct}% atingido (${dailyPnlBrl.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}). Novas simulações voltam amanhã.`,
    );
  }
  if (killActive) {
    return blocked(`Kill switch: ${B3_PAPER_LIMITS.killLosses} perdas seguidas. Pausa de ${B3_PAPER_LIMITS.killPauseHours}h até ${hhmm(killUntilMs)} (BRT).`);
  }
  if (blacklisted) {
    return blocked('Ativo em blacklist: 3 stops seguidos ou taxa de acerto abaixo de 35%. Libera no próximo dia.');
  }
  if (cooldownUntil != null) {
    return blocked(`Cooldown pós-stop: aguarde ${B3_PAPER_LIMITS.stopCooldownMinutes} min após o último stop em ${asset} (até ${hhmm(cooldownUntilMs)} BRT).`);
  }
  if (openForAsset > 0) {
    return blocked('Já existe uma simulação aberta deste ativo. Encerre ou descarte antes de abrir outra.');
  }
  if (openPositions >= B3_PAPER_LIMITS.maxOpenPositions) {
    return blocked(`${openPositions} posições paper abertas (limite ${B3_PAPER_LIMITS.maxOpenPositions}).`);
  }
  if (tradesToday >= B3_PAPER_LIMITS.maxDailyTrades) {
    return blocked(`${tradesToday} trades hoje (limite ${B3_PAPER_LIMITS.maxDailyTrades}). Novas simulações voltam amanhã.`);
  }
  return { allowed: true, ...status };
}

/**
 * Resultado de fechar a simulação no preço informado, em pontos e reais.
 * Stop tem prioridade sobre alvo quando os dois são atingidos. O preço de
 * saída recebe slippage adverso de 1 tick e o resultado líquido desconta
 * emolumentos B3 (dois lados) e IR day trade de 20% sobre ganho positivo.
 */
export function b3SimulationResult(
  simulation: Pick<B3PaperSimulation, 'asset' | 'side' | 'entryPrice' | 'contracts' | 'stopLoss' | 'takeProfit'>,
  exitPrice: number,
): B3SimulationResult | null {
  if (!isValidPrice(exitPrice) || !isValidPrice(simulation.entryPrice)) return null;
  if (!Number.isFinite(simulation.contracts) || simulation.contracts < 1) return null;
  const direction = simulation.side === 'BUY' ? 1 : -1;
  const exitFillPrice = b3AdverseFill(simulation.asset, simulation.side, exitPrice, 'exit');
  const points = (exitFillPrice - simulation.entryPrice) * direction;
  const grossBrl = points * B3_ASSETS[simulation.asset].pointValue * simulation.contracts;
  const costs = b3TradeCosts(simulation.asset, simulation.contracts, grossBrl);
  const riskBrl = simulation.stopLoss != null
    ? Math.abs(simulation.entryPrice - simulation.stopLoss) * B3_ASSETS[simulation.asset].pointValue * simulation.contracts
    : null;
  const rr = riskBrl && riskBrl > 0 ? costs.netBrl / riskBrl : null;

  const hitStop = simulation.stopLoss != null &&
    (simulation.side === 'BUY' ? exitPrice <= simulation.stopLoss : exitPrice >= simulation.stopLoss);
  const hitTarget = simulation.takeProfit != null &&
    (simulation.side === 'BUY' ? exitPrice >= simulation.takeProfit : exitPrice <= simulation.takeProfit);

  return {
    points: round2(points),
    brl: costs.netBrl,
    grossBrl: round2(grossBrl),
    feesBrl: costs.feesBrl,
    irBrl: costs.irBrl,
    exitFillPrice,
    riskBrl: riskBrl != null ? round2(riskBrl) : null,
    rr: rr != null ? round2(rr) : null,
    outcome: hitStop ? 'stop' : hitTarget ? 'target' : 'manual',
  };
}

export type B3TickLike = { symbol: string; price: number; created_at: string };

export type B3AutoClose = {
  id: string;
  symbol: string;
  exitPrice: number;
  closedAt: string;
  outcome: 'target' | 'stop';
  result: B3SimulationResult;
};

/**
 * Saída automática paper: se um tick (preço de novo alerta do TradingView
 * gravado em `b3_ticks`) posterior à abertura tocar o stop ou o alvo, encerra a
 * simulação naquele nível. Não é cotação ao vivo nem execução real; o stop tem
 * prioridade quando os dois são atingidos e o preço de saída é o nível definido
 * no sinal (não o preço do tick).
 */
export function b3AutoCloseSimulations(
  simulations: B3PaperSimulation[],
  ticks: B3TickLike[],
): B3AutoClose[] {
  const ordered = ticks
    .filter((tick) =>
      typeof tick.symbol === 'string' &&
      isValidPrice(tick.price) &&
      Number.isFinite(Date.parse(tick.created_at)))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));

  const closed: B3AutoClose[] = [];
  for (const simulation of simulations) {
    if (simulation.closedAt) continue;
    if (simulation.stopLoss == null && simulation.takeProfit == null) continue;
    const openedMs = Date.parse(simulation.openedAt);
    if (!Number.isFinite(openedMs)) continue;

    for (const tick of ordered) {
      if (tick.symbol !== simulation.symbol) continue;
      const at = Date.parse(tick.created_at);
      if (at <= openedMs) continue;
      const probe = b3SimulationResult(simulation, tick.price);
      if (!probe || probe.outcome === 'manual') continue;
      const exitPrice = probe.outcome === 'stop' ? simulation.stopLoss : simulation.takeProfit;
      if (!isValidPrice(exitPrice)) continue;
      const result = b3SimulationResult(simulation, exitPrice);
      if (!result) continue;
      closed.push({
        id: simulation.id,
        symbol: simulation.symbol,
        exitPrice,
        closedAt: new Date(at).toISOString(),
        outcome: probe.outcome,
        result,
      });
      break;
    }
  }
  return closed;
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
    grossBrl: result.grossBrl,
    feesBrl: result.feesBrl,
    irBrl: result.irBrl,
  } : simulation);
  writeB3Simulations(next, storage ?? safeStorage());
  return next;
}

/** Campos de resultado líquido (custos/slippage/IR) para gravar ao encerrar. */
export function b3ClosedResultFields(result: B3SimulationResult) {
  return {
    outcome: result.outcome,
    resultPoints: result.points,
    resultBrl: result.brl,
    grossBrl: result.grossBrl,
    feesBrl: result.feesBrl,
    irBrl: result.irBrl,
  };
}

/**
 * Estatísticas das simulações encerradas. O resultado é líquido de slippage
 * (1 tick na saída), emolumentos B3 e IR day trade de 20%; o bruto e os
 * custos ficam separados para transparência.
 */
export function b3SimulationStats(simulations: B3PaperSimulation[]): B3SimulationStats {
  const closed = simulations
    .filter((simulation) => typeof simulation.resultBrl === 'number')
    .sort((a, b) => String(a.closedAt ?? a.openedAt).localeCompare(String(b.closedAt ?? b.openedAt)));
  const results = closed.map((simulation) => simulation.resultBrl as number);
  const winValues = results.filter((value) => value > 0);
  const lossValues = results.filter((value) => value < 0);
  const netBrl = results.reduce((total, value) => total + value, 0);
  const grossBrl = closed.reduce(
    (total, simulation) => total + (typeof simulation.grossBrl === 'number' ? simulation.grossBrl : (simulation.resultBrl as number)),
    0,
  );
  const feesBrl = closed.reduce((total, simulation) => total + (typeof simulation.feesBrl === 'number' ? simulation.feesBrl : 0), 0);
  const irBrl = closed.reduce((total, simulation) => total + (typeof simulation.irBrl === 'number' ? simulation.irBrl : 0), 0);
  const rrs = closed
    .map((simulation) => simulation.exitPrice != null
      ? b3SimulationResult(simulation, simulation.exitPrice)?.rr
      : null)
    .filter((value): value is number => typeof value === 'number');
  let run = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const value of results) {
    run += value;
    peak = Math.max(peak, run);
    maxDrawdown = Math.min(maxDrawdown, run - peak);
  }
  const winsSum = winValues.reduce((total, value) => total + value, 0);
  const lossesSum = Math.abs(lossValues.reduce((total, value) => total + value, 0));
  return {
    closed: closed.length,
    wins: winValues.length,
    losses: lossValues.length,
    breakEven: closed.length - winValues.length - lossValues.length,
    winRate: closed.length > 0 ? winValues.length / closed.length : null,
    netBrl: round2(netBrl),
    grossBrl: round2(grossBrl),
    feesBrl: round2(feesBrl),
    irBrl: round2(irBrl),
    avgBrl: closed.length > 0 ? round2(netBrl / closed.length) : null,
    avgRr: rrs.length > 0 ? round2(rrs.reduce((total, value) => total + value, 0) / rrs.length) : null,
    profitFactor: lossesSum > 0 ? round2(winsSum / lossesSum) : null,
    expectancyBrl: closed.length > 0 ? round2(netBrl / closed.length) : null,
    maxDrawdownBrl: round2(Math.abs(maxDrawdown)),
    worstBrl: results.length > 0 ? round2(Math.min(...results)) : 0,
  };
}

export type B3PaperReportFilter = {
  asset?: B3Asset | 'all';
  outcome?: B3SimulationOutcome | 'all';
  fromDay?: string;
  toDay?: string;
};

export type B3PaperReportGroup = {
  key: string;
  label: string;
  trades: number;
  netBrl: number;
  winRate: number | null;
};

export type B3PaperReport = {
  stats: B3SimulationStats;
  filteredClosed: B3PaperSimulation[];
  openCount: number;
  equityCurve: { at: string; cumulativeBrl: number }[];
  byAsset: B3PaperReportGroup[];
  byStrategy: B3PaperReportGroup[];
  byHour: B3PaperReportGroup[];
  daily: { day: string; trades: number; netBrl: number; wins: number; losses: number }[];
};

const groupClosed = (
  closed: B3PaperSimulation[],
  keyOf: (simulation: B3PaperSimulation) => string,
  labelOf: (key: string) => string,
): B3PaperReportGroup[] => {
  const groups = new Map<string, number[]>();
  for (const simulation of closed) {
    const key = keyOf(simulation);
    const list = groups.get(key) ?? [];
    list.push(simulation.resultBrl as number);
    groups.set(key, list);
  }
  return [...groups.entries()].map(([key, values]) => ({
    key,
    label: labelOf(key),
    trades: values.length,
    netBrl: round2(values.reduce((total, value) => total + value, 0)),
    winRate: values.length > 0 ? values.filter((value) => value > 0).length / values.length : null,
  })).sort((a, b) => a.key.localeCompare(b.key));
};

/** Relatório do paper: curva de capital, PnL por ativo/estratégia/horário e resumo diário. */
export function b3PaperReport(
  simulations: B3PaperSimulation[],
  filter: B3PaperReportFilter = {},
): B3PaperReport {
  const opened = simulations.filter((simulation) => simulation.closedAt && typeof simulation.resultBrl === 'number');
  const filteredClosed = opened
    .filter((simulation) => {
      if (filter.asset && filter.asset !== 'all' && simulation.asset !== filter.asset) return false;
      if (filter.outcome && filter.outcome !== 'all' && (simulation.outcome ?? 'manual') !== filter.outcome) return false;
      const day = b3BrtDay(simulation.closedAt as string) ?? '';
      if (filter.fromDay && day < filter.fromDay) return false;
      if (filter.toDay && day > filter.toDay) return false;
      return true;
    })
    .sort((a, b) => Date.parse(a.closedAt as string) - Date.parse(b.closedAt as string));

  const stats = b3SimulationStats(filteredClosed);
  let cumulative = 0;
  const equityCurve = filteredClosed.map((simulation) => {
    cumulative += simulation.resultBrl as number;
    return { at: simulation.closedAt as string, cumulativeBrl: round2(cumulative) };
  });

  const byAsset = groupClosed(filteredClosed, (simulation) => simulation.asset, (key) => B3_ASSETS[key as B3Asset]?.name ?? key);
  const byStrategy = groupClosed(
    filteredClosed,
    (simulation) => simulation.strategy?.trim() || 'manual',
    (key) => (key === 'manual' ? 'Manual (sem estratégia)' : key),
  );
  const byHour = groupClosed(
    filteredClosed,
    (simulation) => {
      const openedMs = Date.parse(simulation.openedAt);
      const hour = Number.isFinite(openedMs) ? Math.floor(b3BrtMinuteOfDay(new Date(openedMs)) / 60) : -1;
      return hour >= 0 ? String(hour).padStart(2, '0') : '--';
    },
    (key) => (key === '--' ? 'Horário inválido' : `${key}h BRT`),
  );

  const dailyMap = new Map<string, { day: string; trades: number; netBrl: number; wins: number; losses: number }>();
  for (const simulation of filteredClosed) {
    const day = b3BrtDay(simulation.closedAt as string) ?? '—';
    const entry = dailyMap.get(day) ?? { day, trades: 0, netBrl: 0, wins: 0, losses: 0 };
    const value = simulation.resultBrl as number;
    entry.trades += 1;
    entry.netBrl = round2(entry.netBrl + value);
    if (value > 0) entry.wins += 1;
    else if (value < 0) entry.losses += 1;
    dailyMap.set(day, entry);
  }
  const daily = [...dailyMap.values()].sort((a, b) => b.day.localeCompare(a.day));

  return {
    stats,
    filteredClosed,
    openCount: simulations.filter((simulation) => !simulation.closedAt).length,
    equityCurve,
    byAsset,
    byStrategy,
    byHour,
    daily,
  };
}

const csvCell = (value: unknown) => {
  const text = String(value ?? '');
  return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** CSV do histórico do paper (separador ; compatível com Excel pt-BR). */
export function b3PaperCsv(simulations: B3PaperSimulation[]): string {
  const header = [
    'id', 'ativo', 'contrato', 'lado', 'contratos', 'estrategia', 'entrada', 'stop', 'alvo',
    'abertura', 'fechamento', 'saida', 'resultado', 'pontos', 'bruto_brl', 'custos_brl', 'ir_brl', 'liquido_brl',
  ];
  const lines = simulations.map((simulation) => [
    simulation.id, simulation.asset, simulation.symbol, simulation.side, simulation.contracts,
    simulation.strategy ?? 'manual', simulation.entryPrice, simulation.stopLoss ?? '', simulation.takeProfit ?? '',
    simulation.openedAt, simulation.closedAt ?? '', simulation.exitPrice ?? '', simulation.outcome ?? '',
    simulation.resultPoints ?? '', simulation.grossBrl ?? simulation.resultBrl ?? '', simulation.feesBrl ?? '',
    simulation.irBrl ?? '', simulation.resultBrl ?? '',
  ].map(csvCell).join(';'));
  return [header.join(';'), ...lines].join('\r\n');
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
