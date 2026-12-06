import { describe, expect, it } from 'vitest';
import { evaluateDemoTrades } from './demoEvaluation';

const trade = (id: string, pnl: number) => ({ id, created_at: `2026-12-05T15:0${id}:00Z`, pnl, entry_price: 100, exit_price: 110, quantity: 2 });
describe('demo results with hypothetical costs', () => {
  it('charges entry and exit notional, without multiplying leverage or changing records', () => {
    const rows = [trade('1', 20)];
    const before = JSON.stringify(rows);
    expect(evaluateDemoTrades(rows, 0.1)).toMatchObject({ gross: 20, costs: 0.42, net: 19.58, wins: 1 });
    expect(JSON.stringify(rows)).toBe(before);
  });
  it('measures loss streak and peak-to-trough decline chronologically', () => {
    expect(evaluateDemoTrades([trade('3', -2), trade('1', 5), trade('2', -3)], 0)).toMatchObject({ count: 3, maxLossStreak: 2, maxDrawdown: 5, net: 0 });
  });
  it('uses net results for wins and losses', () => {
    expect(evaluateDemoTrades([trade('1', 0.1)], 0.1)).toMatchObject({ wins: 0, losses: 1, winRate: 0 });
  });
  it('rejects invalid cost input and ignores malformed trades', () => {
    expect(evaluateDemoTrades([], -1)).toBeNull();
    expect(evaluateDemoTrades([], 1.1)).toBeNull();
    expect(evaluateDemoTrades([{ ...trade('1', 5), quantity: NaN }], 0)?.count).toBe(0);
  });
});