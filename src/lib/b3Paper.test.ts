import { describe, expect, it } from 'vitest';
import {
  B3_PAPER_STORAGE_KEY,
  addB3Simulation,
  b3SimulationGate,
  b3SimulationPreview,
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
});
