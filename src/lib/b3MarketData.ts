import { supabase } from '@/integrations/supabase/client';
import type { B3Asset } from './b3Contracts';

/** Intervalos exibidos nos gráficos (em minutos). */
export type B3ChartInterval = 1 | 5 | 15 | 60;

/** Última cotação de WIN/WDO gravada pelo bridge local do Profit Pro (b3_quotes). */
export type B3Quote = {
  symbol: string;
  asset: B3Asset;
  price: number;
  open: number | null;
  high: number | null;
  low: number | null;
  prevClose: number | null;
  bid: number | null;
  ask: number | null;
  variationPct: number | null;
  trades: number | null;
  quoteTime: string | null;
  updatedAt: string;
  source: string;
};

/** Candle de 1 minuto agregado pelo bridge local (b3_candles_1m). */
export type B3Candle = {
  symbol: string;
  asset: B3Asset;
  /** Início do candle em ISO UTC. */
  bucketStart: string;
  open: number;
  high: number;
  low: number;
  close: number;
  trades: number | null;
};

export type B3QuoteRow = {
  symbol: string;
  asset: string;
  price: number;
  open: number | null;
  high: number | null;
  low: number | null;
  prev_close: number | null;
  bid: number | null;
  ask: number | null;
  variation_pct: number | null;
  trades: number | null;
  quote_time: string | null;
  source: string;
  updated_at: string;
};

export type B3CandleRow = {
  symbol: string;
  asset: string;
  bucket_start: string;
  open: number;
  high: number;
  low: number;
  close: number;
  trades: number | null;
};

const asAsset = (value: string): B3Asset => {
  if (value === 'WIN' || value === 'WDO') return value;
  throw new Error(`Ativo B3 inválido em dado de mercado: ${value}`);
};

const asNumber = (value: number | string | null): number | null => {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

export function mapB3QuoteRow(row: B3QuoteRow): B3Quote {
  const price = Number(row.price);
  if (!Number.isFinite(price) || price <= 0) throw new Error('Cotação B3 inválida: preço ausente.');
  return {
    symbol: row.symbol,
    asset: asAsset(row.asset),
    price,
    open: asNumber(row.open),
    high: asNumber(row.high),
    low: asNumber(row.low),
    prevClose: asNumber(row.prev_close),
    bid: asNumber(row.bid) || null,
    ask: asNumber(row.ask) || null,
    variationPct: asNumber(row.variation_pct),
    trades: asNumber(row.trades),
    quoteTime: row.quote_time,
    updatedAt: row.updated_at,
    source: row.source,
  };
}

export function mapB3CandleRow(row: B3CandleRow): B3Candle {
  const open = Number(row.open);
  const high = Number(row.high);
  const low = Number(row.low);
  const close = Number(row.close);
  if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) {
    throw new Error('Candle B3 inválido.');
  }
  return {
    symbol: row.symbol,
    asset: asAsset(row.asset),
    bucketStart: row.bucket_start,
    open,
    high,
    low,
    close,
    trades: asNumber(row.trades),
  };
}

/** Cotações mais recentes gravadas pelo bridge do Profit Pro (uma por símbolo). */
export async function fetchB3Quotes(): Promise<B3Quote[]> {
  const { data, error } = await supabase
    .from('b3_quotes')
    .select('symbol, asset, price, open, high, low, prev_close, bid, ask, variation_pct, trades, quote_time, source, updated_at');
  if (error) throw error;
  return (data ?? []).map((row) => mapB3QuoteRow(row));
}

/** Candles de 1 minuto de um contrato a partir de `sinceIso` (ISO UTC). */
export async function fetchB3Candles(symbol: string, sinceIso: string, limit = 5000): Promise<B3Candle[]> {
  const { data, error } = await supabase
    .from('b3_candles_1m')
    .select('symbol, asset, bucket_start, open, high, low, close, trades')
    .eq('symbol', symbol)
    .gte('bucket_start', sinceIso)
    .order('bucket_start', { ascending: true })
    .limit(limit);
  if (error) throw error;
  return (data ?? []).map((row) => mapB3CandleRow(row));
}

/**
 * Agrupa candles de 1 minuto no intervalo escolhido (5/15/60 min).
 * Abertura = primeira, fechamento = última, máxima/mínima = extremos do período.
 */
export function aggregateB3Candles(candles: B3Candle[], interval: B3ChartInterval): B3Candle[] {
  const parsed = candles
    .map((candle) => ({ candle, ms: Date.parse(candle.bucketStart) }))
    .filter((item) => Number.isFinite(item.ms))
    .sort((a, b) => a.ms - b.ms);
  if (interval === 1) return parsed.map((item) => item.candle);
  const bucketMs = interval * 60_000;
  const grouped = new Map<number, B3Candle>();
  for (const { candle, ms } of parsed) {
    const key = Math.floor(ms / bucketMs) * bucketMs;
    const current = grouped.get(key);
    if (!current) {
      grouped.set(key, { ...candle, bucketStart: new Date(key).toISOString() });
      continue;
    }
    current.high = Math.max(current.high, candle.high);
    current.low = Math.min(current.low, candle.low);
    current.close = candle.close;
    if (candle.trades != null) current.trades = candle.trades;
  }
  return [...grouped.values()].sort((a, b) => Date.parse(a.bucketStart) - Date.parse(b.bucketStart));
}

/** Faixa de preço (mínima/máxima) com folga para desenhar o eixo Y. */
export function chartPriceBounds(
  candles: Pick<B3Candle, 'high' | 'low'>[],
  paddingRatio = 0.06,
): { min: number; max: number } | null {
  if (candles.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const candle of candles) {
    if (candle.low < min) min = candle.low;
    if (candle.high > max) max = candle.high;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  if (min === max) {
    const pad = Math.max(Math.abs(min) * 0.001, 0.5);
    return { min: min - pad, max: max + pad };
  }
  const pad = (max - min) * paddingRatio;
  return { min: min - pad, max: max + pad };
}

/** Formata preço B3 no padrão brasileiro (até 1 casa decimal, ex.: 170.275 / 5.648,5). */
export function formatB3Price(value: number): string {
  return value.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 1 });
}

/** Formata variação percentual com sinal. */
export function formatB3Variation(value: number | null): string {
  if (value == null) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}

type BrtParts = { day: string; month: string; hour: string; minute: string };

function brtParts(iso: string | null): BrtParts | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return { day: pick('day'), month: pick('month'), hour: pick('hour'), minute: pick('minute') };
}

/** Horário de Brasília a partir de um ISO (HH:mm). */
export function brtTime(iso: string | null): string {
  const parts = brtParts(iso);
  return parts ? `${parts.hour}:${parts.minute}` : '—';
}

/** Dia/mês de Brasília (dd/MM). */
export function brtDayMonth(iso: string | null): string {
  const parts = brtParts(iso);
  return parts ? `${parts.day}/${parts.month}` : '—';
}

/** Data e hora de Brasília (dd/MM HH:mm). */
export function brtDateTime(iso: string | null): string {
  const parts = brtParts(iso);
  return parts ? `${parts.day}/${parts.month} ${parts.hour}:${parts.minute}` : '—';
}

/**
 * Negócios (NEG) do RTD é acumulado no pregão; a atividade do candle é a
 * diferença para o candle anterior. Sem base confiável (queda/ausência), null.
 */
export function candleTradesDelta(candles: Pick<B3Candle, 'trades'>[]): (number | null)[] {
  return candles.map((candle, index) => {
    if (index === 0 || candle.trades == null) return null;
    const previous = candles[index - 1].trades;
    if (previous == null || candle.trades < previous) return null;
    return candle.trades - previous;
  });
}

/** Marcas do eixo de preço distribuídas entre mínimo e máximo. */
export function chartPriceTicks(bounds: { min: number; max: number }, count = 5): number[] {
  if (count < 2) return [bounds.min, bounds.max];
  return Array.from(
    { length: count },
    (_, index) => bounds.min + ((bounds.max - bounds.min) * index) / (count - 1),
  );
}

/** Idade da última gravação do bridge (heartbeat a cada ~30 s quando está rodando). */
export function quoteFreshnessLabel(
  updatedAt: string | null,
  nowMs: number,
  staleAfterMs = 90_000,
): string {
  const at = updatedAt ? Date.parse(updatedAt) : NaN;
  if (!Number.isFinite(at)) return 'sem horário do bridge';
  const ageMs = Math.max(0, nowMs - at);
  if (ageMs <= staleAfterMs) return 'bridge ativo';
  const minutes = Math.round(ageMs / 60_000);
  if (minutes < 60) return `bridge sem atualizar há ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `bridge sem atualizar há ${hours} h`;
  return `bridge sem atualizar há ${Math.round(hours / 24)} d`;
}
