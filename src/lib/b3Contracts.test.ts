import { describe, expect, it } from 'vitest';
import {
  B3_CONTRACT_SCHEDULE, B3_HOLIDAYS, B3_LATE_OPEN_DAYS, activeContract, b3WinExpiry, b3WdoExpiry,
  contractExpiry, isB3SessionOpen, isB3TradingDay, pointsAndValue, latestB3PreEntry, tradingViewSymbol,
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
  it('rola WDO para F27 em 02/12 e para G27 em 05/01/2027', () => {
    expect(activeContract('WDO', new Date('2026-12-01T15:00:00Z'))).toBe('WDOZ26');
    expect(activeContract('WDO', new Date('2026-12-02T15:00:00Z'))).toBe('WDOF27');
    expect(activeContract('WDO', new Date('2027-01-04T15:00:00Z'))).toBe('WDOF27');
    expect(activeContract('WDO', new Date('2027-01-05T15:00:00Z'))).toBe('WDOG27');
  });
  it('rola WIN para G27 em 17/12 (WIN só vence em meses pares; WINF27 não existe)', () => {
    expect(activeContract('WIN', new Date('2026-12-16T15:00:00Z'))).toBe('WINZ26');
    expect(activeContract('WIN', new Date('2026-12-17T15:00:00Z'))).toBe('WING27');
    expect(activeContract('WIN', new Date('2026-12-20T15:00:00Z'))).toBe('WING27');
    expect(activeContract('WIN', new Date('2027-02-17T15:00:00Z'))).toBe('WING27');
    expect(activeContract('WIN', new Date('2027-02-18T15:00:00Z'))).toBe('WINJ27');
    expect(B3_CONTRACT_SCHEDULE.some((entry) => entry.symbol === 'WINF27')).toBe(false);
  });
  it('pregão 09:00-17:50 BRT, sem fim de semana', () => {
    expect(isB3SessionOpen(new Date('2026-12-01T12:00:00Z'))).toBe(true);  // 09:00 BRT
    expect(isB3SessionOpen(new Date('2026-12-01T21:00:00Z'))).toBe(false); // 18:00 BRT
    expect(isB3SessionOpen(new Date('2026-12-05T15:00:00Z'))).toBe(false); // sábado
  });
  it('fecha em feriados nacionais e vésperas de Natal/Ano-Novo', () => {
    for (const day of ['2026-12-24', '2026-12-25', '2026-12-31', '2027-01-01', '2027-02-08', '2027-02-09',
      '2027-03-26', '2027-04-21', '2027-05-27', '2027-09-07', '2027-10-12', '2027-11-02', '2027-11-15',
      '2027-12-24', '2027-12-31']) {
      expect(isB3SessionOpen(new Date(`${day}T14:00:00Z`)), day).toBe(false);
      expect(isB3TradingDay(day), day).toBe(false);
      expect(B3_HOLIDAYS.has(day), day).toBe(true);
    }
    // 09/07 (Revolução Constitucionalista) e feriados de São Paulo não fecham a B3.
    expect(isB3SessionOpen(new Date('2027-07-09T14:00:00Z'))).toBe(true);
    expect(isB3SessionOpen(new Date('2027-01-25T14:00:00Z'))).toBe(true);
    expect(isB3SessionOpen(new Date('2026-12-21T12:00:00Z'))).toBe(true); // segunda normal, 09:00 BRT
  });
  it('Quarta-feira de Cinzas abre às 13:00 BRT', () => {
    expect(B3_LATE_OPEN_DAYS.has('2027-02-10')).toBe(true);
    expect(isB3SessionOpen(new Date('2027-02-10T12:00:00Z'))).toBe(false); // 09:00 BRT
    expect(isB3SessionOpen(new Date('2027-02-10T15:30:00Z'))).toBe(false); // 12:30 BRT
    expect(isB3SessionOpen(new Date('2027-02-10T16:00:00Z'))).toBe(true);  // 13:00 BRT
    expect(isB3SessionOpen(new Date('2027-02-10T20:50:00Z'))).toBe(true);  // 17:50 BRT
    expect(isB3SessionOpen(new Date('2027-02-10T20:51:00Z'))).toBe(false); // 17:51 BRT
    expect(isB3SessionOpen(new Date('2026-02-18T12:00:00Z'))).toBe(false);
    expect(isB3SessionOpen(new Date('2026-02-18T16:00:00Z'))).toBe(true);
  });
  it('valor do ponto: WIN R$0,20 e WDO R$10', () => {
    expect(pointsAndValue('WIN', 130000, 130100).brl).toBeCloseTo(20);
    expect(pointsAndValue('WDO', 5400, 5405).brl).toBeCloseTo(50);
  });
  it('gráfico do TradingView acompanha o contrato vigente', () => {
    expect(tradingViewSymbol('WIN', new Date('2026-12-16T15:00:00Z'))).toBe('BMFBOVESPA:WINZ2026');
    expect(tradingViewSymbol('WIN', new Date('2026-12-17T15:00:00Z'))).toBe('BMFBOVESPA:WING2027');
    expect(tradingViewSymbol('WIN', new Date('2027-03-01T15:00:00Z'))).toBe('BMFBOVESPA:WINJ2027');
    expect(tradingViewSymbol('WDO', new Date('2026-12-03T15:00:00Z'))).toBe('BMFBOVESPA:WDOF2027');
    expect(tradingViewSymbol('WDO', new Date('2027-01-05T15:00:00Z'))).toBe('BMFBOVESPA:WDOG2027');
  });
  it('fora da vigência cadastrada o gráfico cai no contrato contínuo', () => {
    expect(tradingViewSymbol('WIN', new Date('2030-03-01T15:00:00Z'))).toBe('BMFBOVESPA:WIN1!');
    expect(tradingViewSymbol('WDO', new Date('2030-03-01T15:00:00Z'))).toBe('BMFBOVESPA:WDO1!');
  });
  it('conta os dias até o vencimento do contrato vigente (data BRT)', () => {
    expect(contractExpiry('WIN', new Date('2026-12-16T15:00:00Z'))).toEqual({ symbol: 'WINZ26', daysLeft: 0 });
    expect(contractExpiry('WIN', new Date('2026-12-14T15:00:00Z'))).toEqual({ symbol: 'WINZ26', daysLeft: 2 });
    expect(contractExpiry('WDO', new Date('2026-12-14T15:00:00Z'))).toEqual({ symbol: 'WDOF27', daysLeft: 21 });
    expect(contractExpiry('WIN', new Date('2027-03-01T15:00:00Z'))).toEqual({ symbol: 'WINJ27', daysLeft: 44 });
    expect(contractExpiry('WIN', new Date('2030-03-01T15:00:00Z'))).toBeNull();
  });
  it('gera vencimentos pelas regras da B3 (WIN quarta mais próxima do dia 15; WDO 1º dia útil)', () => {
    expect(b3WinExpiry(2027, 2)).toBe('2027-02-17');
    expect(b3WinExpiry(2027, 4)).toBe('2027-04-14');
    expect(b3WinExpiry(2027, 6)).toBe('2027-06-16');
    expect(b3WinExpiry(2027, 8)).toBe('2027-08-18');
    expect(b3WinExpiry(2027, 10)).toBe('2027-10-13');
    expect(b3WinExpiry(2027, 12)).toBe('2027-12-15');
    expect(b3WdoExpiry(2027, 1)).toBe('2027-01-04'); // 01/01 feriado
    expect(b3WdoExpiry(2027, 2)).toBe('2027-02-01');
    expect(b3WdoExpiry(2027, 5)).toBe('2027-05-03'); // 01/05 sábado, 02/05 domingo
    expect(b3WdoExpiry(2027, 6)).toBe('2027-06-01');
  });
  it('agenda de contratos cobre 2026 a 2029 sem buraco e sem contrato repetido', () => {
    const byAsset = new Map<string, typeof B3_CONTRACT_SCHEDULE>();
    const symbols = new Set<string>();
    for (const entry of B3_CONTRACT_SCHEDULE) {
      expect(symbols.has(entry.symbol), entry.symbol).toBe(false);
      symbols.add(entry.symbol);
      const asset = entry.symbol.slice(0, 3);
      byAsset.set(asset, [...(byAsset.get(asset) ?? []), entry]);
    }
    for (const [asset, entries] of byAsset) {
      const sorted = [...entries].sort((a, b) => a.from.localeCompare(b.from));
      for (let i = 1; i < sorted.length; i += 1) {
        const previousEnd = Date.parse(`${sorted[i - 1].to}T00:00:00Z`);
        const nextStart = Date.parse(`${sorted[i].from}T00:00:00Z`);
        expect(nextStart - previousEnd, `${sorted[i - 1].symbol} → ${sorted[i].symbol}`).toBe(86_400_000);
      }
      for (const entry of entries) expect(entry.to <= '2029-12-31').toBe(true);
      if (asset === 'WIN') {
        // WIN só vence em meses pares (letras G, J, M, Q, V, Z).
        for (const entry of entries.filter((c) => c.symbol !== 'WINZ26')) {
          expect('GJMQVZ', entry.symbol).toContain(entry.symbol.charAt(3));
        }
        expect(sorted[sorted.length - 1]?.symbol).toBe('WINZ29');
      }
      if (asset === 'WDO') {
        expect(sorted[sorted.length - 1]?.symbol).toBe('WDOZ29');
      }
    }
    expect(activeContract('WIN', new Date('2029-12-12T15:00:00Z'))).toBe('WINZ29');
    expect(activeContract('WDO', new Date('2029-12-03T15:00:00Z'))).toBe('WDOZ29');
    expect(activeContract('WIN', new Date('2029-12-13T15:00:00Z'))).toBeNull();
    expect(activeContract('WDO', new Date('2029-12-04T15:00:00Z'))).toBeNull();
  });
});
