import { describe, expect, it } from 'vitest';
import { activeContract, isB3SessionOpen, pointsAndValue } from './b3Contracts';

describe('B3', () => {
  it('rola WDO para F27 em 02/12', () => {
    expect(activeContract('WDO', new Date('2026-12-01T15:00:00Z'))).toBe('WDOZ26');
    expect(activeContract('WDO', new Date('2026-12-02T15:00:00Z'))).toBe('WDOF27');
  });
  it('rola WIN para F27 em 17/12', () => {
    expect(activeContract('WIN', new Date('2026-12-16T15:00:00Z'))).toBe('WINZ26');
    expect(activeContract('WIN', new Date('2026-12-17T15:00:00Z'))).toBe('WINF27');
  });
  it('pregão 09:00-17:50 BRT, sem fim de semana', () => {
    expect(isB3SessionOpen(new Date('2026-12-01T12:00:00Z'))).toBe(true);  // 09:00 BRT
    expect(isB3SessionOpen(new Date('2026-12-01T21:00:00Z'))).toBe(false); // 18:00 BRT
    expect(isB3SessionOpen(new Date('2026-12-05T15:00:00Z'))).toBe(false); // sábado
  });
  it('valor do ponto: WIN R$0,20 e WDO R$10', () => {
    expect(pointsAndValue('WIN', 130000, 130100).brl).toBeCloseTo(20);
    expect(pointsAndValue('WDO', 5400, 5405).brl).toBeCloseTo(50);
  });
});
