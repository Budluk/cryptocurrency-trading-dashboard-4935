import { describe, expect, test } from 'vitest';
import { calculateTradePnl, calculateTradePnlPercent } from './tradePnl';

describe('tradePnl', () => {
  test('PnL absoluto usa quantidade do ativo base, sem alavancagem', () => {
    expect(calculateTradePnl('Buy', 100, 110, 2)).toBe(20);
    expect(calculateTradePnl('SELL', 100, 90, 2)).toBe(20);
    expect(calculateTradePnl('Sell', 100, 110, 2)).toBe(-20);
    expect(calculateTradePnl('BUY', 100, 90, 2)).toBe(-20);
  });

  test('entradas inválidas não produzem PnL', () => {
    expect(calculateTradePnl('Buy', 0, 110, 2)).toBe(0);
    expect(calculateTradePnl('Buy', 100, Number.NaN, 2)).toBe(0);
    expect(calculateTradePnl('Buy', 100, 110, -2)).toBe(0);
  });

  test('PnL percentual aplica a alavancagem sobre o retorno do preço', () => {
    expect(calculateTradePnlPercent('Buy', 100, 110, 5)).toBeCloseTo(50);
    expect(calculateTradePnlPercent('Sell', 100, 90, 5)).toBeCloseTo(50);
    expect(calculateTradePnlPercent('Buy', 100, 90, 5)).toBeCloseTo(-50);
    expect(calculateTradePnlPercent('Buy', 100, 110, 0)).toBe(0);
  });
});
