import { describe, expect, it } from 'vitest';
import { mapB3PaperTradeRow, type B3PaperTradeRow } from './b3PaperRemote';

const base: B3PaperTradeRow = {
  id: 'trade-1',
  signal_id: 'signal-1',
  asset: 'WIN',
  symbol: 'WING27',
  side: 'BUY',
  entry_price: 130000,
  stop_loss: 129350,
  take_profit: 131300,
  confidence: 85,
  contracts: 2,
  opened_at: '2026-12-20T14:00:00.000Z',
  signal_at: '2026-12-20T13:59:00.000Z',
  closed_at: null,
  exit_price: null,
  result_points: null,
  result_brl: null,
  outcome: null,
};

describe('b3PaperRemote', () => {
  it('mapeia simulação aberta mantendo o vínculo com o sinal', () => {
    const simulation = mapB3PaperTradeRow(base);
    expect(simulation).toMatchObject({
      id: 'trade-1',
      signalId: 'signal-1',
      asset: 'WIN',
      symbol: 'WING27',
      side: 'BUY',
      entryPrice: 130000,
      stopLoss: 129350,
      takeProfit: 131300,
      contracts: 2,
    });
    expect(simulation.closedAt).toBeUndefined();
    expect(simulation.exitPrice).toBeUndefined();
    expect(simulation.savedToAccount).toBe(true);
  });

  it('mapeia simulação encerrada com resultado e desfecho', () => {
    const simulation = mapB3PaperTradeRow({
      ...base,
      closed_at: '2026-12-20T14:30:00.000Z',
      exit_price: 131300,
      result_points: 1300,
      result_brl: 520,
      outcome: 'target',
    });
    expect(simulation.closedAt).toBe('2026-12-20T14:30:00.000Z');
    expect(simulation.exitPrice).toBe(131300);
    expect(simulation.resultPoints).toBe(1300);
    expect(simulation.resultBrl).toBe(520);
    expect(simulation.outcome).toBe('target');
  });

  it('mapeia estratégia e detalhamento de custos quando presentes', () => {
    const simulation = mapB3PaperTradeRow({
      ...base,
      strategy: 'pullback',
      closed_at: '2026-12-20T14:30:00.000Z',
      exit_price: 131300,
      result_points: 1295,
      result_brl: 206.2,
      outcome: 'target',
      gross_brl: 259,
      fees_brl: 1,
      ir_brl: 51.6,
    });
    expect(simulation.strategy).toBe('pullback');
    expect(simulation.grossBrl).toBe(259);
    expect(simulation.feesBrl).toBe(1);
    expect(simulation.irBrl).toBe(51.6);
    // Linha sem as colunas novas continua válida e sem custos detalhados.
    const legacy = mapB3PaperTradeRow(base);
    expect(legacy.strategy).toBeUndefined();
    expect(legacy.grossBrl).toBeUndefined();
  });

  it('rejeita linha com ativo ou lado inválido', () => {
    expect(() => mapB3PaperTradeRow({ ...base, asset: 'DOL' })).toThrow('Ativo B3 inválido');
    expect(() => mapB3PaperTradeRow({ ...base, side: 'HOLD' })).toThrow('Lado inválido');
  });
});
