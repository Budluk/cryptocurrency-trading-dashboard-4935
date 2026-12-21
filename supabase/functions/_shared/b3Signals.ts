/**
 * Helpers puros para sinais B3. Nenhuma função desta pasta envia ordem:
 * a B3 é integrada como fonte de sinais e simulação ao lado da Bybit.
 */

import {
  B3_LATE_OPEN_DAYS,
  isB3Symbol,
  isB3TradingDay,
  isExpiredB3Symbol,
  normalizeSymbol,
} from './exchangeRegistry.ts';
import { RISK, clampLeverage } from './autonomousRisk.ts';

export interface B3Alert {
  action: string;
  symbol: string;
  price: number;
  confidence: number;
  qty?: number;
  atr?: number;
  rsi?: number;
  stop_loss?: number;
  take_profit?: number;
  leverage?: number;
  market?: string;
  exchange?: string;
}

export interface NormalizedB3Alert {
  symbol: string;
  side: 'BUY' | 'SELL';
  price: number;
  confidence: number;
  qty: number;
  atr: number | null;
  rsi: number | null;
  stopLoss: number;
  takeProfit: number;
  leverage: number;
}

export type B3Validation = { ok: true; alert: NormalizedB3Alert } | { ok: false; reason: string };

/**
 * Pregão B3: dias úteis (sem feriados nacionais, Carnaval, Sexta-feira Santa,
 * Corpus Christi e 24/31 de dezembro), 09:00–17:50 em Brasília.
 * Na Quarta-feira de Cinzas a sessão começa às 13:00.
 */
export function isB3TradingWindow(date: Date): boolean {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return false;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const day = `${get('year')}-${get('month')}-${get('day')}`;
  if (!isB3TradingDay(day)) return false;
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  const start = B3_LATE_OPEN_DAYS.has(day) ? 13 * 60 : 9 * 60;
  return minutes >= start && minutes <= 17 * 60 + 50;
}

export function validateB3Alert(input: B3Alert, date = new Date()): B3Validation {
  // Validação genérica: a lista de contratos e a vigência ficam no registry.
  if (!isB3Symbol(input.symbol, date) || isExpiredB3Symbol(input.symbol)) {
    return { ok: false, reason: 'Símbolo B3 inválido ou contrato não vigente na data atual' };
  }
  if (!/^(buy|sell|compra|venda)$/i.test(String(input.action ?? ''))) {
    return { ok: false, reason: 'Ação deve ser buy ou sell' };
  }
  const price = Number(input.price);
  if (!Number.isFinite(price) || price <= 0) return { ok: false, reason: 'Preço inválido' };
  const confidence = Number(input.confidence);
  if (!Number.isFinite(confidence) || confidence < 80) return { ok: false, reason: 'Confiança mínima 80' };
  if (!isB3TradingWindow(date)) return { ok: false, reason: 'Fora do pregão B3 (dias úteis, 09:00-17:50 BRT; Cinzas a partir das 13:00)' };

  const side = /^(buy|compra)$/i.test(input.action) ? 'BUY' : 'SELL';
  const atr = Number.isFinite(Number(input.atr)) ? Number(input.atr) : null;
  const direction = side === 'BUY' ? -1 : 1;
  const defaultStop = price * (1 + direction * RISK.maxStopPct / 100);
  let stopLoss = Number.isFinite(Number(input.stop_loss)) ? Number(input.stop_loss) : defaultStop;
  const rawStopPct = Math.abs(price - stopLoss) / price * 100;
  if (rawStopPct > RISK.maxStopPct) stopLoss = defaultStop;
  const takeProfit = Number.isFinite(Number(input.take_profit)) && Number(input.take_profit) > 0
    ? Number(input.take_profit)
    : price * (1 - direction * RISK.maxStopPct * 3 / 100);

  return {
    ok: true,
    alert: {
      symbol: normalizeSymbol('B3', input.symbol),
      side,
      price,
      confidence,
      qty: Number(input.qty) > 0 ? Number(input.qty) : 1,
      atr,
      rsi: Number.isFinite(Number(input.rsi)) ? Number(input.rsi) : null,
      stopLoss,
      takeProfit,
      leverage: clampLeverage(Number(input.leverage) || RISK.minLeverage),
    },
  };
}

export function b3SignalRow(alert: NormalizedB3Alert, source: string, at: Date = new Date()) {
  return {
    symbol: alert.symbol,
    side: alert.side,
    price: alert.price,
    confidence: alert.confidence,
    qty: alert.qty,
    atr: alert.atr,
    rsi: alert.rsi,
    stop_loss: alert.stopLoss,
    take_profit: alert.takeProfit,
    leverage: alert.leverage,
    source,
    mode: 'signal_only',
    executed: false,
    created_at: at.toISOString(),
  };
}

export function b3TickRow(alert: NormalizedB3Alert, at: Date = new Date()) {
  return {
    symbol: alert.symbol,
    price: alert.price,
    atr: alert.atr,
    rsi: alert.rsi,
    created_at: at.toISOString(),
  };
}

/** Texto curto para o painel; nunca inclui segredos. */
export function describeB3Alert(alert: NormalizedB3Alert): string {
  return `${alert.side === 'BUY' ? 'COMPRA' : 'VENDA'} ${alert.qty} ${alert.symbol} @ ${alert.price} (${alert.confidence}%)`;
}
