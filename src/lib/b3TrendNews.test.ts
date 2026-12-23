import { describe, expect, it } from 'vitest';
import { b3IntradayTrend } from './b3TrendNews';
import type { B3Quote } from './b3MarketData';

const quote = (over: Partial<B3Quote> = {}): B3Quote => ({
  symbol: 'WING27',
  asset: 'WIN',
  price: 168065,
  open: 169920,
  high: 170065,
  low: 167165,
  prevClose: 170275,
  bid: null,
  ask: null,
  variationPct: -1.2979,
  trades: 5659213,
  quoteTime: '2026-12-22T21:31:29+00:00',
  updatedAt: '2026-12-23T01:45:31+00:00',
  source: 'profit-rtd',
  ...over,
});

describe('b3IntradayTrend', () => {
  it('classifica queda abaixo da abertura como viés de baixa', () => {
    const trend = b3IntradayTrend(quote());
    expect(trend?.bias).toBe('baixa');
    expect(trend?.label).toBe('Viés de baixa');
    expect(trend?.rangePosition).toBeCloseTo(900 / 2900, 5);
    expect(trend?.detail).toContain('-1,30%');
    expect(trend?.detail).toContain('abaixo da abertura');
    expect(trend?.detail).toContain('parte baixa');
  });

  it('classifica alta acima da abertura como viés de alta', () => {
    const trend = b3IntradayTrend(
      quote({
        symbol: 'WDOF27',
        asset: 'WDO',
        price: 5664,
        open: 5659.5,
        high: 5684,
        low: 5641.5,
        prevClose: 5648,
        variationPct: 0.2833,
      }),
    );
    expect(trend?.bias).toBe('alta');
    expect(trend?.detail).toContain('acima da abertura');
    expect(trend?.detail).toContain('região média');
  });

  it('variação pequena ou preço contra a abertura fica lateral', () => {
    expect(b3IntradayTrend(quote({ variationPct: 0.05, price: 169921, open: 169920 }))?.bias).toBe('lateral');
    expect(b3IntradayTrend(quote({ variationPct: 0.9, price: 169000, open: 169920 }))?.bias).toBe('lateral');
    expect(b3IntradayTrend(quote({ variationPct: -0.9, price: 170000, open: 169920 }))?.bias).toBe('lateral');
  });

  it('sem cotação retorna null e sem faixa não calcula posição', () => {
    expect(b3IntradayTrend(null)).toBeNull();
    expect(b3IntradayTrend(undefined)).toBeNull();
    const trend = b3IntradayTrend(quote({ high: 0, low: 0 }));
    expect(trend?.rangePosition).toBeNull();
    expect(trend?.detail).not.toContain('faixa do dia');
  });
});
