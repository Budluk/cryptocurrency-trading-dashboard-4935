export interface TradeCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TradePositionSnapshot {
  symbol: string;
  side: "Buy" | "Sell";
  entry: number;
  mark: number;
  qty: number;
  leverage?: number;
}

export type TradeRegime = "ALTA" | "BAIXA" | "LATERAL";

export interface TradeChartStats {
  regime: TradeRegime;
  rvol: number | null;
  atrPct: number | null;
  emaFast: number;
  emaSlow: number;
}

function positive(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function finite(value: unknown, fallback = 0): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function asList(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object" && "list" in raw) {
    const list = (raw as { list?: unknown }).list;
    if (Array.isArray(list)) return list;
  }
  return [];
}

/** Bybit devolve as velas mais recentes primeiro; o gráfico precisa da ordem cronológica. */
export function parseTradeCandles(raw: unknown): TradeCandle[] {
  const candles: TradeCandle[] = [];
  for (const row of asList(raw)) {
    if (!Array.isArray(row)) continue;
    const candle: TradeCandle = {
      time: finite(row[0]),
      open: finite(row[1]),
      high: finite(row[2]),
      low: finite(row[3]),
      close: finite(row[4]),
      volume: finite(row[5]),
    };
    if ([candle.open, candle.high, candle.low, candle.close].every((v) => Number.isFinite(v) && v > 0)) {
      candles.push(candle);
    }
  }
  return candles.reverse();
}

/** Lê a posição aberta da Bybit para usar entrada/mark reais no gráfico do chat. */
export function parseOpenPosition(raw: unknown, symbol: string): TradePositionSnapshot | null {
  const wanted = symbol.trim().toUpperCase();
  for (const item of asList(raw)) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (String(row.symbol ?? "").trim().toUpperCase() !== wanted) continue;
    const qty = positive(row.size);
    if (qty === undefined) continue;
    const entry = positive(row.avgPrice) ?? positive(row.entryPrice);
    const mark = positive(row.markPrice) ?? positive(row.lastPrice);
    if (entry === undefined || mark === undefined) continue;
    return {
      symbol: wanted,
      side: String(row.side ?? "").toUpperCase().startsWith("S") ? "Sell" : "Buy",
      entry,
      mark,
      qty,
      leverage: positive(row.leverage),
    };
  }
  return null;
}

function ema(values: readonly number[], period: number): number {
  if (!values.length) return 0;
  const factor = 2 / (period + 1);
  let result = values[0];
  for (let index = 1; index < values.length; index += 1) {
    result = values[index] * factor + result * (1 - factor);
  }
  return result;
}

function average(values: readonly number[]): number {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function atrPercent(candles: readonly TradeCandle[]): number | null {
  const window = candles.slice(-15);
  if (window.length < 2) return null;
  const ranges: number[] = [];
  for (let index = 1; index < window.length; index += 1) {
    const previousClose = window[index - 1].close;
    const current = window[index];
    ranges.push(Math.max(
      current.high - current.low,
      Math.abs(current.high - previousClose),
      Math.abs(current.low - previousClose),
    ));
  }
  const lastClose = window[window.length - 1].close;
  if (lastClose <= 0) return null;
  return (average(ranges) / lastClose) * 100;
}

/** Regime, RVOL e ATR derivados das velas; nenhum dado vem de chave de exchange. */
export function buildTradeChartStats(candles: readonly TradeCandle[]): TradeChartStats | null {
  if (candles.length < 8) return null;
  const closes = candles.map((candle) => candle.close);
  const emaFast = ema(closes, 8);
  const emaSlow = ema(closes, 21);
  const spread = emaSlow > 0 ? ((emaFast - emaSlow) / emaSlow) * 100 : 0;
  const regime: TradeRegime = spread > 0.05 ? "ALTA" : spread < -0.05 ? "BAIXA" : "LATERAL";
  const recentVolumes = candles.slice(-21).map((candle) => candle.volume);
  const lastVolume = recentVolumes[recentVolumes.length - 1] ?? 0;
  const baseline = recentVolumes.slice(0, -1).filter((volume) => volume > 0);
  return {
    regime,
    rvol: baseline.length ? lastVolume / average(baseline) : null,
    atrPct: atrPercent(candles),
    emaFast,
    emaSlow,
  };
}
