export interface TradeCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** Bybit devolve as velas mais recentes primeiro; o gráfico precisa da ordem cronológica. */
export function parseTradeCandles(raw: unknown): TradeCandle[] {
  if (!Array.isArray(raw)) return [];
  const candles: TradeCandle[] = [];
  for (const row of raw) {
    if (!Array.isArray(row)) continue;
    const candle: TradeCandle = {
      time: Number(row[0]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
    };
    if ([candle.open, candle.high, candle.low, candle.close].every((v) => Number.isFinite(v) && v > 0)) {
      candles.push(candle);
    }
  }
  return candles.reverse();
}
