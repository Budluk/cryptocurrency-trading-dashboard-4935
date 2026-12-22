import { describe, expect, it } from 'vitest';
import {
  aggregateB3Candles,
  brtDateTime,
  brtDayMonth,
  brtTime,
  candleTradesDelta,
  chartPriceBounds,
  chartPriceTicks,
  formatB3Price,
  formatB3Variation,
  mapB3CandleRow,
  mapB3QuoteRow,
  quoteFreshnessLabel,
  type B3Candle,
  type B3QuoteRow,
} from './b3MarketData';

const quoteRow: B3QuoteRow = {
  symbol: 'WING27',
  asset: 'WIN',
  price: 170275,
  open: 168120,
  high: 170880,
  low: 167110,
  prev_close: 168005,
  bid: 0,
  ask: 0,
  variation_pct: 1.35115,
  trades: 5007321,
  quote_time: '2026-12-21T21:31:20+00:00',
  source: 'profit-rtd',
  updated_at: '2026-12-22T02:19:51+00:00',
};

const candle = (bucketStart: string, open: number, high: number, low: number, close: number): B3Candle => ({
  symbol: 'WING27',
  asset: 'WIN',
  bucketStart,
  open,
  high,
  low,
  close,
  trades: 1,
});

describe('b3MarketData', () => {
  it('mapeia a cotação do Profit RTD e trata oferta zero como ausente', () => {
    expect(mapB3QuoteRow(quoteRow)).toEqual({
      symbol: 'WING27',
      asset: 'WIN',
      price: 170275,
      open: 168120,
      high: 170880,
      low: 167110,
      prevClose: 168005,
      bid: null,
      ask: null,
      variationPct: 1.35115,
      trades: 5007321,
      quoteTime: '2026-12-21T21:31:20+00:00',
      updatedAt: '2026-12-22T02:19:51+00:00',
      source: 'profit-rtd',
    });
  });

  it('rejeita ativo desconhecido e candle com preço inválido', () => {
    expect(() => mapB3QuoteRow({ ...quoteRow, asset: 'PETR' })).toThrow(/Ativo B3 inválido/);
    expect(
      mapB3CandleRow({
        symbol: 'WDOF27',
        asset: 'WDO',
        bucket_start: '2026-12-21T13:00:00Z',
        open: 5648,
        high: 5650,
        low: 5647,
        close: 5648,
        trades: 10,
      }),
    ).toEqual({
      symbol: 'WDOF27',
      asset: 'WDO',
      bucketStart: '2026-12-21T13:00:00Z',
      open: 5648,
      high: 5650,
      low: 5647,
      close: 5648,
      trades: 10,
    });
    expect(() =>
      mapB3CandleRow({
        symbol: 'WDOF27',
        asset: 'WDO',
        bucket_start: '2026-12-21T13:00:00Z',
        open: 0,
        high: 5650,
        low: 5647,
        close: 5648,
        trades: null,
      }),
    ).toThrow(/Candle B3 inválido/);
  });

  it('agrega candles de 1 minuto em 5 minutos preservando os extremos', () => {
    const candles = [
      candle('2026-12-21T13:00:00.000Z', 100, 102, 99, 101),
      candle('2026-12-21T13:01:00.000Z', 101, 105, 100, 104),
      candle('2026-12-21T13:03:00.000Z', 104, 104, 98, 99),
      candle('2026-12-21T13:30:00.000Z', 110, 112, 109, 111),
    ];
    const aggregated = aggregateB3Candles(candles, 5);
    expect(aggregated).toHaveLength(2);
    expect(aggregated[0]).toMatchObject({
      bucketStart: '2026-12-21T13:00:00.000Z',
      open: 100,
      high: 105,
      low: 98,
      close: 99,
    });
    expect(aggregated[1]).toMatchObject({
      bucketStart: '2026-12-21T13:30:00.000Z',
      open: 110,
      high: 112,
      low: 109,
      close: 111,
    });
  });

  it('mantém candles de 1 minuto ordenados e ignora datas inválidas', () => {
    const candles = [
      candle('2026-12-21T13:02:00.000Z', 102, 103, 101, 102.5),
      { ...candle('data-invalida', 1, 1, 1, 1) },
      candle('2026-12-21T13:00:00.000Z', 100, 101, 99, 100.5),
      candle('2026-12-21T13:01:00.000Z', 100.5, 104, 100, 102),
    ];
    const aggregated = aggregateB3Candles(candles, 15);
    expect(aggregated).toHaveLength(1);
    expect(aggregated[0]).toMatchObject({
      bucketStart: '2026-12-21T13:00:00.000Z',
      open: 100,
      high: 104,
      low: 99,
      close: 102.5,
    });
    expect(aggregateB3Candles([], 5)).toEqual([]);
    expect(aggregateB3Candles(candles.slice(0, 1), 1)[0].bucketStart).toBe('2026-12-21T13:02:00.000Z');
  });

  it('calcula a faixa do gráfico com folga e sem faixa degenerada', () => {
    expect(chartPriceBounds([])).toBeNull();
    const bounds = chartPriceBounds([{ high: 105, low: 95 }], 0.1);
    expect(bounds).toEqual({ min: 94, max: 106 });
    const flat = chartPriceBounds([{ high: 100, low: 100 }]);
    expect(flat!.min).toBeLessThan(100);
    expect(flat!.max).toBeGreaterThan(100);
  });

  it('formata preços, variação e horário de Brasília', () => {
    expect(formatB3Price(170275)).toMatch(/^170\.275$/);
    expect(formatB3Price(5648.5)).toMatch(/^5\.648,5$/);
    expect(formatB3Variation(1.351)).toBe('+1,35%');
    expect(formatB3Variation(-0.668)).toBe('-0,67%');
    expect(formatB3Variation(null)).toBe('—');
    expect(brtTime('2026-12-21T21:31:20+00:00')).toBe('18:31');
    expect(brtTime('2026-12-22T02:59:00Z')).toBe('23:59');
    expect(brtTime('2026-12-22T03:00:00Z')).toBe('00:00');
    expect(brtTime(null)).toBe('—');
    expect(brtDayMonth('2026-12-22T02:59:00Z')).toBe('21/12');
    expect(brtDateTime('2026-12-21T21:31:20+00:00')).toBe('21/12 18:31');
    expect(brtDateTime('inválida')).toBe('—');
  });

  it('calcula a atividade do candle pela variação do acumulado de negócios', () => {
    const delta = candleTradesDelta([
      { trades: 100 },
      { trades: 112 },
      { trades: 112 },
      { trades: 130 },
      { trades: null },
      { trades: 140 },
    ]);
    expect(delta).toEqual([null, 12, 0, 18, null, null]);
  });

  it('distribui as marcas do eixo de preço', () => {
    expect(chartPriceTicks({ min: 94, max: 106 }, 5)).toEqual([94, 97, 100, 103, 106]);
    expect(chartPriceTicks({ min: 10, max: 20 }, 1)).toEqual([10, 20]);
  });

  it('descreve a idade da gravação do bridge', () => {
    const now = Date.parse('2026-12-22T13:00:00Z');
    expect(quoteFreshnessLabel('2026-12-22T12:59:30Z', now)).toBe('bridge ativo');
    expect(quoteFreshnessLabel('2026-12-22T12:55:00Z', now)).toBe('bridge sem atualizar há 5 min');
    expect(quoteFreshnessLabel('2026-12-22T10:00:00Z', now)).toBe('bridge sem atualizar há 3 h');
    expect(quoteFreshnessLabel('2026-12-20T12:00:00Z', now)).toBe('bridge sem atualizar há 2 d');
    expect(quoteFreshnessLabel(null, now)).toBe('sem horário do bridge');
  });
});
