import { describe, expect, it } from 'vitest';
import {
  B3_CONTRACT_SCHEDULE, activeContract, contractExpiry, isB3SessionOpen, pointsAndValue, latestB3PreEntry, tradingViewSymbol,
} from './b3Contracts';

describe('B3', () => {
  const now = new Date('2026-12-03T15:00:00Z');
  const signal = (symbol: string, side: string, executed = false, created_at = '2026-12-03T14:00:00Z') =>
    ({ symbol, side, executed, created_at });
  it('mostra compra de WIN antes da execução, sem misturar o dólar', () => {
    const buy = signal('WINZ26', 'BUY');
    expect(latestB3PreEntry([signal('WDOF27', 'SELL'), buy], 'WIN', now)).toEqual(buy);
  });
  it('mostra venda de WDO antes da execução, sem misturar o índice', () => {
    const sell = signal('WDOF27', 'SELL');
    expect(latestB3PreEntry([signal('WINZ26', 'BUY'), sell], 'WDO', now)).toEqual(sell);
  });
  it('não apresenta operação executada como sinal pré-entrada', () => {
    expect(latestB3PreEntry([signal('WINZ26', 'BUY', true)], 'WIN', now)).toBeUndefined();
  });
  it('não apresenta contrato anterior como sinal do contrato vigente', () => {
    expect(latestB3PreEntry([signal('WDOZ26', 'SELL')], 'WDO', now)).toBeUndefined();
  });
  it('seleciona o sinal mais recente sem alterar o histórico', () => {
    const older = signal('WINZ26', 'BUY');
    const newer = signal('WINZ26', 'SELL', false, '2026-12-03T14:01:00Z');
    const rows = [older, newer];
    expect(latestB3PreEntry(rows, 'WIN', now)).toEqual(newer);
    expect(rows).toEqual([older, newer]);
  });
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
  it('gráfico do TradingView acompanha o contrato vigente', () => {
    expect(tradingViewSymbol('WIN', new Date('2026-12-16T15:00:00Z'))).toBe('BMFBOVESPA:WINZ2026');
    expect(tradingViewSymbol('WIN', new Date('2026-12-17T15:00:00Z'))).toBe('BMFBOVESPA:WINF2027');
    expect(tradingViewSymbol('WDO', new Date('2026-12-03T15:00:00Z'))).toBe('BMFBOVESPA:WDOF2027');
  });
  it('fora da vigência o gráfico cai no contrato contínuo', () => {
    expect(tradingViewSymbol('WIN', new Date('2027-03-01T15:00:00Z'))).toBe('BMFBOVESPA:WIN1!');
    expect(tradingViewSymbol('WDO', new Date('2027-03-01T15:00:00Z'))).toBe('BMFBOVESPA:WDO1!');
  });
  it('conta os dias até o vencimento do contrato vigente (data BRT)', () => {
    expect(contractExpiry('WIN', new Date('2026-12-16T15:00:00Z'))).toEqual({ symbol: 'WINZ26', daysLeft: 0 });
    expect(contractExpiry('WIN', new Date('2026-12-14T15:00:00Z'))).toEqual({ symbol: 'WINZ26', daysLeft: 2 });
    expect(contractExpiry('WDO', new Date('2026-12-14T15:00:00Z'))).toEqual({ symbol: 'WDOF27', daysLeft: 48 });
    expect(contractExpiry('WIN', new Date('2027-03-01T15:00:00Z'))).toBeNull();
  });
  it('agenda de contratos não tem buraco entre um contrato e o seguinte', () => {
    const byAsset = new Map<string, typeof B3_CONTRACT_SCHEDULE>();
    for (const entry of B3_CONTRACT_SCHEDULE) {
      const asset = entry.symbol.slice(0, 3);
      byAsset.set(asset, [...(byAsset.get(asset) ?? []), entry]);
    }
    for (const entries of byAsset.values()) {
      const sorted = [...entries].sort((a, b) => a.from.localeCompare(b.from));
      for (let i = 1; i < sorted.length; i += 1) {
        const previousEnd = Date.parse(`${sorted[i - 1].to}T00:00:00Z`);
        const nextStart = Date.parse(`${sorted[i].from}T00:00:00Z`);
        expect(nextStart - previousEnd).toBe(86_400_000);
      }
    }
  });
});
