import { describe, expect, it } from 'vitest';
import {
  B3_PAPER_STORAGE_KEY,
  addB3Simulation,
  b3ContractSizing,
  b3SimulationGate,
  b3SimulationPreview,
  b3SimulationResult,
  b3SimulationStats,
  closeB3Simulation,
  readB3Simulations,
  removeB3Simulation,
  type B3PaperSimulation,
  type B3SignalLike,
} from './b3Paper';

const now = new Date('2026-12-03T15:00:00Z'); // 12:00 BRT, pregão aberto
const signal = (patch: Partial<B3SignalLike> = {}): B3SignalLike => ({
  symbol: 'WINZ26',
  side: 'BUY',
  price: 130_000,
  confidence: 85,
  stop_loss: 129_900,
  take_profit: 130_200,
  created_at: '2026-12-03T14:58:00Z',
  ...patch,
});

const memoryStorage = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
};

const simulation = (patch: Partial<B3PaperSimulation> = {}): B3PaperSimulation => ({
  id: 'sim-1',
  asset: 'WIN',
  symbol: 'WINZ26',
  side: 'BUY',
  entryPrice: 130_000,
  stopLoss: 129_900,
  takeProfit: 130_200,
  confidence: 85,
  contracts: 1,
  openedAt: '2026-12-03T15:00:00Z',
  signalAt: '2026-12-03T14:58:00Z',
  ...patch,
});

describe('simulação B3', () => {
  it('calcula entrada, stop, alvo e risco em reais do sinal', () => {
    const preview = b3SimulationPreview('WIN', signal());
    expect(preview).not.toBeNull();
    expect(preview).toMatchObject({
      symbol: 'WINZ26',
      side: 'BUY',
      entryPrice: 130_000,
      riskBrl: 20, // 100 pts * R$0,20
      rewardBrl: 40, // 200 pts * R$0,20
      rr: 2,
    });
    expect(preview!.stop!.points).toBe(100);
    expect(preview!.target!.points).toBe(200);
  });

  it('calcula risco do dólar por contrato', () => {
    const preview = b3SimulationPreview('WDO', signal({
      symbol: 'WDOF27', side: 'SELL', price: 5_400, stop_loss: 5_405, take_profit: 5_390,
    }), 2);
    expect(preview).toMatchObject({ riskBrl: 100, rewardBrl: 200, contracts: 2 });
  });

  it('recusa stop/alvo do lado errado, confiança baixa ou preço inválido', () => {
    expect(b3SimulationPreview('WIN', signal({ stop_loss: 130_100 }))).toBeNull();
    expect(b3SimulationPreview('WIN', signal({ take_profit: 129_900 }))).toBeNull();
    expect(b3SimulationPreview('WIN', signal({ confidence: 79 }))).toBeNull();
    expect(b3SimulationPreview('WIN', signal({ price: 0 }))).toBeNull();
    expect(b3SimulationPreview('WDO', signal({ symbol: 'WDOF27', side: 'SELL', price: 5_400, stop_loss: 5_390 }))).toBeNull();
  });

  it('libera simulação com pregão aberto, contrato vigente e sinal recente', () => {
    const gate = b3SimulationGate('WIN', signal(), now);
    expect(gate.allowed).toBe(true);
    if (gate.allowed) expect(gate.preview.entryPrice).toBe(130_000);
  });

  it('bloqueia pregão fechado, sinal antigo, sem sinal e contrato fora de vigência', () => {
    const closed = new Date('2026-12-03T22:00:00Z'); // 19:00 BRT
    expect(b3SimulationGate('WIN', signal(), closed)).toMatchObject({ allowed: false, reason: expect.stringContaining('Pregão fechado') });
    expect(b3SimulationGate('WIN', signal({ created_at: '2026-12-03T14:50:00Z' }), now)).toMatchObject({ allowed: false, reason: expect.stringContaining('5 minutos') });
    expect(b3SimulationGate('WIN', undefined, now)).toMatchObject({ allowed: false, reason: expect.stringContaining('Aguardando') });
    expect(b3SimulationGate('WIN', signal({ symbol: 'WDOF27' }), now)).toMatchObject({ allowed: false, reason: expect.stringContaining('vigência') });
    expect(b3SimulationGate('WIN', signal(), now, { unavailable: true })).toMatchObject({ allowed: false });
  });

  it('não simula sinal com horário inválido ou confiança abaixo do mínimo', () => {
    expect(b3SimulationGate('WIN', signal({ created_at: 'amanhã' }), now)).toMatchObject({ allowed: false });
    expect(b3SimulationGate('WIN', signal({ confidence: 50 }), now)).toMatchObject({ allowed: false });
  });

  it('guarda e remove simulações locais sem tocar em ordem real', () => {
    const storage = memoryStorage();
    expect(readB3Simulations(storage)).toEqual([]);

    const one = simulation();
    const afterAdd = addB3Simulation(one, storage);
    expect(afterAdd).toEqual([one]);
    expect(JSON.parse(storage.getItem(B3_PAPER_STORAGE_KEY) ?? '[]')).toEqual([one]);

    const afterRemove = removeB3Simulation('sim-1', storage);
    expect(afterRemove).toEqual([]);
    expect(readB3Simulations(storage)).toEqual([]);
  });

  it('ignora JSON corrompido ou linha incompleta', () => {
    const storage = memoryStorage();
    storage.setItem(B3_PAPER_STORAGE_KEY, 'not-json');
    expect(readB3Simulations(storage)).toEqual([]);
    storage.setItem(B3_PAPER_STORAGE_KEY, JSON.stringify([{ id: 'x' }, simulation()]));
    expect(readB3Simulations(storage)).toEqual([simulation()]);
  });

  it('calcula resultado em pontos e reais, com stop tendo prioridade', () => {
    expect(b3SimulationResult(simulation(), 130_200)).toMatchObject({
      points: 200, brl: 40, riskBrl: 20, rr: 2, outcome: 'target',
    });
    const sell = simulation({
      asset: 'WDO', symbol: 'WDOF27', side: 'SELL', entryPrice: 5_400, stopLoss: 5_405, takeProfit: 5_390,
    });
    expect(b3SimulationResult(sell, 5_405)).toMatchObject({ points: -5, brl: -50, rr: -1, outcome: 'stop' });
    expect(b3SimulationResult(sell, 5_390)).toMatchObject({ points: 10, brl: 100, rr: 2, outcome: 'target' });
    expect(b3SimulationResult(sell, 5_398)).toMatchObject({ points: 2, brl: 20, outcome: 'manual' });
    expect(b3SimulationResult(sell, 0)).toBeNull();
  });

  it('multiplica o resultado pelos contratos', () => {
    const two = simulation({ contracts: 2 });
    expect(b3SimulationResult(two, 130_200)).toMatchObject({ points: 200, brl: 80, riskBrl: 40, rr: 2 });
  });

  it('encerra a simulação com resultado e mantém o histórico', () => {
    const storage = memoryStorage();
    addB3Simulation(simulation({ id: 'a' }), storage);
    addB3Simulation(simulation({ id: 'b', side: 'SELL', entryPrice: 130_100, stopLoss: 130_200, takeProfit: 129_900 }), storage);

    const afterClose = closeB3Simulation('a', 130_200, storage, new Date('2026-12-03T16:00:00Z'));
    expect(afterClose.find((row) => row.id === 'a')).toMatchObject({
      exitPrice: 130_200, outcome: 'target', resultPoints: 200, resultBrl: 40,
      closedAt: '2026-12-03T16:00:00.000Z',
    });

    // Encerrar de novo não sobrescreve o resultado original.
    const again = closeB3Simulation('a', 129_900, storage);
    expect(again.find((row) => row.id === 'a')?.resultBrl).toBe(40);

    closeB3Simulation('b', 130_200, storage);
    const stats = b3SimulationStats(readB3Simulations(storage));
    expect(stats).toMatchObject({ closed: 2, wins: 1, losses: 1, winRate: 0.5, netBrl: 20, avgBrl: 10 });
    expect(stats.avgRr).toBe(0.5);
  });

  it('não encerra com preço inválido nem id inexistente', () => {
    const storage = memoryStorage();
    addB3Simulation(simulation(), storage);
    expect(closeB3Simulation('nao-existe', 130_200, storage)).toHaveLength(1);
    expect(closeB3Simulation('sim-1', 0, storage)[0].closedAt).toBeUndefined();
  });

  it('dimensiona contratos pelo risco de 0,5% do capital', () => {
    expect(b3ContractSizing('WIN', 130_000, 129_900, 10_000)).toMatchObject({
      riskBudgetBrl: 50, riskPerContractBrl: 20, contracts: 2, capped: false, stopTooWide: false,
    });
    expect(b3ContractSizing('WDO', 5_400, 5_405, 10_000)).toMatchObject({
      riskBudgetBrl: 50, riskPerContractBrl: 50, contracts: 1,
    });
    // Orçamento menor que o risco de 1 contrato: mantém 1 e não inventa fração.
    expect(b3ContractSizing('WIN', 130_000, 129_900, 1_000)).toMatchObject({ contracts: 1 });
    // Stop largo (1%) é sinalizado mesmo com orçamento sobrando.
    expect(b3ContractSizing('WIN', 1_000, 990, 1_000_000)).toMatchObject({ stopTooWide: true });
    // Teto de contratos.
    expect(b3ContractSizing('WIN', 130_000, 129_900, 10_000_000)).toMatchObject({ contracts: 20, capped: true });
    // Sem stop e capital inválido.
    expect(b3ContractSizing('WIN', 130_000, null, 10_000)).toMatchObject({ contracts: 1, riskPerContractBrl: null });
    expect(b3ContractSizing('WIN', 130_000, 129_900, 0)).toBeNull();
  });
});
