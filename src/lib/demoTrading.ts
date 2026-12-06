/**
 * Regras puras do modo demo operacional.
 *
 * Nenhuma função de cálculo aqui acessa rede, banco ou credenciais. Elas são
 * usadas pelo `useDemoTrading` para calcular margem, PnL e saídas de stop/take
 * profit sem depender da API da exchange — o que mantém o demo isolado de
 * ordens reais. As funções de storage apenas guardam preferências locais.
 */

import { calculateTradePnl } from './tradePnl';

export const DEMO_INITIAL_BALANCE = 20;
export const DEMO_MAX_MARGIN_RATIO = 0.95;
export const DEMO_MODE_STORAGE_KEY = "trading-demo-mode";
const DEMO_LEVERAGE_PREFIX = "demo-position-leverage:";

export type DemoSide = "Buy" | "Sell";
export type DemoExitReason = "stop_loss" | "take_profit";

export interface DemoTradePlan {
  symbol: string;
  side: DemoSide;
  price: number;
  quantity: number;
  leverage: number;
  stopLoss: number;
  takeProfit: number;
  confidence: number;
  margin: number;
  usdSize: number;
}

const DEMO_LEVERAGE = 5;
const DEMO_STOP_PCT = 0.004; // 0,4% — dentro do teto de risco de 0,5%
const DEMO_TAKE_PROFIT_PCT = 0.01; // 1% — R:R 2,5:1

/**
 * Plano determinístico de um ciclo demo. Não consulta IA, horário, saldo real
 * nem exchange: apenas transforma o preço público recebido em uma ordem paper.
 */
export function planDemoTrade(params: {
  symbol: string;
  price: number;
  changePct?: number;
  balance: number;
  openSymbols?: string[];
}): DemoTradePlan | null {
  const { symbol, price, changePct = 0, balance, openSymbols = [] } = params;
  if (!symbol || !Number.isFinite(price) || price <= 0) return null;
  if (!Number.isFinite(balance) || balance <= 0) return null;
  if (openSymbols.includes(symbol)) return null;

  const available = demoAvailableMargin(balance);
  if (available <= 0) return null;

  const side: DemoSide = changePct >= 0 ? "Buy" : "Sell";
  const minQty = price > 1000 ? 0.001 : 0.01;
  const step = minQty;
  const targetMargin = Math.min(available * 0.5, 5);
  const rawQty = (targetMargin * DEMO_LEVERAGE) / price;
  const quantity = Number(Math.max(minQty, Math.floor(rawQty / step) * step).toFixed(6));

  const margin = calculateDemoMargin(price, quantity, DEMO_LEVERAGE);
  if (margin <= 0 || margin > available) return null;

  const stopLoss = side === "Buy"
    ? price * (1 - DEMO_STOP_PCT)
    : price * (1 + DEMO_STOP_PCT);
  const takeProfit = side === "Buy"
    ? price * (1 + DEMO_TAKE_PROFIT_PCT)
    : price * (1 - DEMO_TAKE_PROFIT_PCT);

  return {
    symbol,
    side,
    price,
    quantity,
    leverage: DEMO_LEVERAGE,
    stopLoss,
    takeProfit,
    confidence: 70,
    margin,
    usdSize: price * quantity,
  };
}

/**
 * PnL de uma posição demo em USDT.
 *
 * A alavancagem não é multiplicada aqui: `quantity` já é a quantidade do ativo
 * base e foi dimensionada com `price * quantity / leverage` na margem. O mesmo
 * cálculo é usado no fallback de posições reais, para kill switch, ML e painel
 * não divergirem.
 */
export function calculateDemoPnl(
  side: DemoSide,
  entryPrice: number,
  exitPrice: number,
  quantity: number,
): number {
  return calculateTradePnl(side, entryPrice, exitPrice, quantity);
}

/**
 * Margem reservada ao abrir uma posição demo.
 * `leverage` é o multiplicador (ex.: 5 = 5x), não a divisão da margem.
 */
export function calculateDemoMargin(
  entryPrice: number,
  quantity: number,
  leverage: number,
): number {
  if (![entryPrice, quantity, leverage].every(Number.isFinite)) return 0;
  if (entryPrice <= 0 || quantity <= 0 || leverage <= 0) return 0;
  return (entryPrice * quantity) / leverage;
}

/** Maior margem que o saldo demo permite usar em uma abertura. */
export function demoAvailableMargin(balance: number): number {
  if (!Number.isFinite(balance) || balance <= 0) return 0;
  return balance * DEMO_MAX_MARGIN_RATIO;
}

/**
 * Decide se uma posição demo deve sair por stop ou take profit.
 * Stop tem precedência quando os dois níveis são cruzados no mesmo tick.
 */
export function demoExitReason(
  side: DemoSide,
  price: number,
  stopLoss: number | null | undefined,
  takeProfit: number | null | undefined,
): DemoExitReason | null {
  if (!Number.isFinite(price) || price <= 0) return null;

  if (stopLoss != null && Number.isFinite(stopLoss)) {
    if (side === "Buy" && price <= stopLoss) return "stop_loss";
    if (side === "Sell" && price >= stopLoss) return "stop_loss";
  }

  if (takeProfit != null && Number.isFinite(takeProfit)) {
    if (side === "Buy" && price >= takeProfit) return "take_profit";
    if (side === "Sell" && price <= takeProfit) return "take_profit";
  }

  return null;
}

/** Move o stop a favor depois de um ganho mínimo, sem afrouxar o stop atual. */
export const DEMO_TRAIL_ACTIVATION_PCT = 0.005; // 0,5% a favor
export const DEMO_TRAIL_STOP_PCT = 0.002; // 0,2% de distância do preço

export function applyDemoTrailingStop(
  side: DemoSide,
  entryPrice: number,
  currentPrice: number,
  stopLoss: number | null | undefined,
): number | null {
  const prices = [entryPrice, currentPrice];
  if (!prices.every(Number.isFinite) || entryPrice <= 0 || currentPrice <= 0) return null;

  const base = stopLoss != null && Number.isFinite(stopLoss) && stopLoss > 0
    ? stopLoss
    : null;

  if (side === 'Buy') {
    if (currentPrice < entryPrice * (1 + DEMO_TRAIL_ACTIVATION_PCT)) return base;
    const trailing = currentPrice * (1 - DEMO_TRAIL_STOP_PCT);
    return base == null ? trailing : Math.max(base, trailing);
  }

  if (currentPrice > entryPrice * (1 - DEMO_TRAIL_ACTIVATION_PCT)) return base;
  const trailing = currentPrice * (1 + DEMO_TRAIL_STOP_PCT);
  return base == null ? trailing : Math.min(base, trailing);
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * O modo demo (paper) é o padrão: só sai dele quando o usuário grava "false".
 * Reload/primeiro acesso nunca abrem a conta real sem escolha explícita.
 */
export function readDemoMode(): boolean {
  return safeStorage()?.getItem(DEMO_MODE_STORAGE_KEY) !== "false";
}

export function writeDemoMode(enabled: boolean): void {
  const storage = safeStorage();
  if (!storage) return;
  storage.setItem(DEMO_MODE_STORAGE_KEY, enabled ? "true" : "false");
}

/**
 * `demo_positions` não tem coluna de alavancagem; guardamos o multiplicador
 * localmente para que o PnL não mude após um reload.
 */
export function rememberDemoLeverage(positionId: string, leverage: number): void {
  safeStorage()?.setItem(`${DEMO_LEVERAGE_PREFIX}${positionId}`, String(leverage));
}

export function recallDemoLeverage(positionId: string, fallback: number): number {
  const raw = safeStorage()?.getItem(`${DEMO_LEVERAGE_PREFIX}${positionId}`);
  const parsed = raw == null ? NaN : Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function forgetDemoLeverage(positionId: string): void {
  safeStorage()?.removeItem(`${DEMO_LEVERAGE_PREFIX}${positionId}`);
}
