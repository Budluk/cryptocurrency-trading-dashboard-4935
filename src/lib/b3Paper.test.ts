import { describe, expect, it } from 'vitest';
import {
  B3_PAPER_LIMITS,
  B3_PAPER_STORAGE_KEY,
  addB3Simulation,
  b3AutoCloseSimulations,
  b3ContractSizing,
  b3PaperLimits,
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

  it('limita a perda diária a 2% do capital e libera no próximo dia', () => {
    const loss = simulation({
      id: 'loss', closedAt: '2026-12-03T16:00:00Z', exitPrice: 129900, outcome: 'stop', resultPoints: -100, resultBrl: -200,
    });
    expect(b3PaperLimits('WIN', [loss], 10_000, now)).toMatchObject({
      allowed: false, dailyPnlBrl: -200, dailyPnlPct: -2, reason: expect.stringContaining('perda diária de 2%'),
    });
    expect(b3PaperLimits('WDO', [loss], 10_000, now).allowed).toBe(false);
    // Perda dentro do limite não bloqueia.
    expect(b3PaperLimits('WIN', [{ ...loss, resultBrl: -199 }], 10_000, now).allowed).toBe(true);
    // Prejuízo de outro dia não conta para hoje.
    expect(b3PaperLimits('WIN', [{ ...loss, closedAt: '2026-12-02T16:00:00Z' }], 10_000, now).allowed).toBe(true);
    // Sem capital informado o limite percentual não é aplicado.
    expect(b3PaperLimits('WIN', [loss], 0, now).allowed).toBe(true);
    // O gate usa o mesmo limite antes de abrir a simulação.
    expect(b3SimulationGate('WIN', signal(), now, { simulations: [loss], capital: 10_000 })).toMatchObject({
      allowed: false, reason: expect.stringContaining('perda diária'),
    });
    expect(b3SimulationGate('WIN', signal(), now, { simulations: [loss] }).allowed).toBe(true);
  });

  it('bloqueia o 21º trade do dia e conta trades abertos hoje (BRT)', () => {
    const dayTrades = Array.from({ length: B3_PAPER_LIMITS.maxDailyTrades }, (_, index) => simulation({
      id: `win-${index}`, openedAt: '2026-12-03T15:00:00Z', closedAt: '2026-12-03T15:10:00Z',
      exitPrice: 130050, outcome: 'manual', resultPoints: 50, resultBrl: 10,
    }));
    expect(b3PaperLimits('WDO', dayTrades.slice(0, 19), 10_000, now)).toMatchObject({ allowed: true, tradesToday: 19 });
    expect(b3PaperLimits('WDO', dayTrades, 10_000, now)).toMatchObject({
      allowed: false, tradesToday: 20, reason: expect.stringContaining('limite 20'),
    });
    // Simulações abertas ontem não contam como trades de hoje.
    const yesterday = dayTrades.map((row, index) => ({ ...row, openedAt: `2026-12-02T15:${String(index).padStart(2, '0')}:00Z` }));
    expect(b3PaperLimits('WDO', yesterday, 10_000, now)).toMatchObject({ allowed: true, tradesToday: 0 });
  });

  it('permite só uma simulação aberta por ativo e respeita o teto de posições', () => {
    const openWin = simulation({ id: 'open-win' });
    expect(b3PaperLimits('WIN', [openWin], 10_000, now)).toMatchObject({
      allowed: false, openForAsset: 1, reason: expect.stringMatching(/já existe uma simulação aberta/i),
    });
    expect(b3PaperLimits('WDO', [openWin], 10_000, now)).toMatchObject({ allowed: true, openPositions: 1, openForAsset: 0 });
    // Encerrada não ocupa vaga.
    expect(b3PaperLimits('WIN', [{ ...openWin, closedAt: '2026-12-03T15:30:00Z', outcome: 'manual', resultBrl: 0 }], 10_000, now).allowed).toBe(true);
  });

  it('pausa 3h após 3 perdas seguidas (kill switch) e retoma depois', () => {
    const losses = [14, 15, 16].map((hour, index) => simulation({
      id: `loss-${index}`, openedAt: `2026-12-03T${hour}:00:00Z`, closedAt: `2026-12-03T${hour}:30:00Z`,
      exitPrice: 129950, outcome: 'manual', resultPoints: -50, resultBrl: -10,
    }));
    expect(b3PaperLimits('WIN', losses, 10_000, new Date('2026-12-03T17:00:00Z'))).toMatchObject({
      allowed: false, consecutiveLosses: 3, killUntil: '2026-12-03T19:30:00.000Z',
      reason: expect.stringContaining('Kill switch'),
    });
    // 3h depois da última perda, libera (UTC 19h não é janela bloqueada).
    expect(b3PaperLimits('WIN', losses, 10_000, new Date('2026-12-03T19:30:00Z'))).toMatchObject({ allowed: true });
    // Um acerto no fim zera a sequência.
    const recovered = [...losses, simulation({
      id: 'win', openedAt: '2026-12-03T16:40:00Z', closedAt: '2026-12-03T16:50:00Z',
      exitPrice: 130010, outcome: 'manual', resultPoints: 10, resultBrl: 2,
    })];
    expect(b3PaperLimits('WIN', recovered, 10_000, new Date('2026-12-03T17:00:00Z'))).toMatchObject({
      allowed: true, consecutiveLosses: 0, killUntil: null,
    });
  });

  it('coloca o ativo em blacklist após 3 stops seguidos ou taxa de acerto < 35%', () => {
    const stops = [14, 15, 16].map((hour, index) => simulation({
      id: `stop-${index}`, openedAt: `2026-12-03T${hour}:00:00Z`, closedAt: `2026-12-03T${hour}:10:00Z`,
      exitPrice: 129900, outcome: 'stop', resultPoints: -100, resultBrl: -20,
    }));
    // 20:00Z: pausa do kill switch já passou; blacklist do ativo continua até o próximo dia.
    const night = new Date('2026-12-03T20:00:00Z');
    expect(b3PaperLimits('WIN', stops, 10_000, night)).toMatchObject({
      allowed: false, blacklisted: true, reason: expect.stringContaining('blacklist'),
    });
    // O outro ativo não herda a blacklist.
    expect(b3PaperLimits('WDO', stops, 10_000, night)).toMatchObject({ allowed: true, blacklisted: false });
    // No dia seguinte a blacklist do ativo é liberada.
    expect(b3PaperLimits('WIN', stops, 10_000, new Date('2026-12-04T15:00:00Z'))).toMatchObject({ allowed: true, blacklisted: false });

    // Taxa de acerto baixa: 1 acerto e 4 perdas (últimas duas perdas → sem kill switch).
    const mixed = [
      { resultBrl: 20, outcome: 'manual' as const, hour: 14 },
      { resultBrl: -10, outcome: 'manual' as const, hour: 14 },
      { resultBrl: -10, outcome: 'manual' as const, hour: 15 },
      { resultBrl: 20, outcome: 'manual' as const, hour: 15 },
      { resultBrl: -10, outcome: 'manual' as const, hour: 16 },
      { resultBrl: -10, outcome: 'manual' as const, hour: 16 },
    ].map((row, index) => simulation({
      id: `mixed-${index}`, asset: 'WDO', symbol: 'WDOF27', side: 'SELL', entryPrice: 5400, stopLoss: 5405, takeProfit: 5390,
      openedAt: `2026-12-03T${String(row.hour).padStart(2, '0')}:00:00Z`,
      closedAt: `2026-12-03T${String(row.hour).padStart(2, '0')}:20:00Z`,
      exitPrice: 5400, outcome: row.outcome, resultBrl: row.resultBrl,
    }));
    expect(b3PaperLimits('WDO', mixed, 10_000, night)).toMatchObject({
      allowed: false, blacklisted: true, consecutiveLosses: 2, reason: expect.stringContaining('blacklist'),
    });
  });

  it('bloqueia a janela de baixa liquidez (13 UTC = 10h BRT) sem afetar o resto do pregão', () => {
    // 03/12/2026 10:30 BRT = 13:30 UTC.
    expect(b3PaperLimits('WIN', [], 10_000, new Date('2026-12-03T13:30:00Z'))).toMatchObject({
      allowed: false, reason: expect.stringContaining('Horário bloqueado (10h BRT)'),
    });
    expect(b3PaperLimits('WIN', [], 10_000, new Date('2026-12-03T14:00:00Z')).allowed).toBe(true);  // 11:00 BRT
    expect(b3PaperLimits('WIN', [], 10_000, new Date('2026-12-03T15:00:00Z')).allowed).toBe(true);  // 12:00 BRT
    expect(b3SimulationGate('WIN', signal({ created_at: '2026-12-03T13:25:00Z' }), new Date('2026-12-03T13:30:00Z'), { simulations: [] })).toMatchObject({
      allowed: false, reason: expect.stringContaining('Horário bloqueado'),
    });
  });

  it('fecha automaticamente no primeiro tick (preço de alerta) que toca o alvo ou o stop', () => {
    const open = simulation({ id: 'a', openedAt: '2026-12-03T15:00:00Z' });
    const ticks = [
      { symbol: 'WINZ26', price: 130_200, created_at: '2026-12-03T14:59:00Z' }, // antes da abertura: ignora
      { symbol: 'WDOF27', price: 5_390, created_at: '2026-12-03T15:00:30Z' },    // outro contrato
      { symbol: 'WINZ26', price: 130_050, created_at: '2026-12-03T15:01:00Z' }, // não toca nada
      { symbol: 'WINZ26', price: 130_260, created_at: '2026-12-03T15:02:00Z' }, // alvo (sai no nível 130200)
      { symbol: 'WINZ26', price: 129_700, created_at: '2026-12-03T15:03:00Z' }, // stop depois: ignorado
    ];
    const closed = b3AutoCloseSimulations([open], ticks);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({
      id: 'a', symbol: 'WINZ26', outcome: 'target', exitPrice: 130_200, closedAt: '2026-12-03T15:02:00.000Z',
      result: { points: 200, brl: 40, riskBrl: 20, rr: 2, outcome: 'target' },
    });
  });

  it('saída automática respeita o stop, o lado da venda e a ordem cronológica dos ticks', () => {
    const buy = simulation({ id: 'buy' });
    // Preço além do stop: sai no nível do stop, não no preço do tick.
    expect(b3AutoCloseSimulations([buy], [
      { symbol: 'WINZ26', price: 129_800, created_at: '2026-12-03T15:05:00Z' },
    ])[0]).toMatchObject({ outcome: 'stop', exitPrice: 129_900, result: { points: -100, brl: -20, outcome: 'stop' } });

    // Venda no WDO: alvo abaixo, stop acima.
    const sell = simulation({
      id: 'sell', asset: 'WDO', symbol: 'WDOF27', side: 'SELL', entryPrice: 5_400, stopLoss: 5_405, takeProfit: 5_390,
      openedAt: '2026-12-03T15:00:00Z',
    });
    expect(b3AutoCloseSimulations([sell], [
      { symbol: 'WDOF27', price: 5_390, created_at: '2026-12-03T15:10:00Z' },
    ])[0]).toMatchObject({ outcome: 'target', exitPrice: 5_390, result: { points: 10, brl: 100, outcome: 'target' } });
    expect(b3AutoCloseSimulations([sell], [
      { symbol: 'WDOF27', price: 5_405, created_at: '2026-12-03T15:10:00Z' },
    ])[0]).toMatchObject({ outcome: 'stop', exitPrice: 5_405, result: { points: -5, brl: -50, outcome: 'stop' } });

    // Primeiro tick cronológico vence, mesmo que a lista chegue fora de ordem.
    const stopFirst = b3AutoCloseSimulations([buy], [
      { symbol: 'WINZ26', price: 130_250, created_at: '2026-12-03T15:06:00Z' },
      { symbol: 'WINZ26', price: 129_850, created_at: '2026-12-03T15:05:00Z' },
    ]);
    expect(stopFirst[0]).toMatchObject({ outcome: 'stop', exitPrice: 129_900, closedAt: '2026-12-03T15:05:00.000Z' });
  });

  it('não fecha simulação já encerrada, sem stop/alvo ou com tick inválido', () => {
    const already = simulation({ id: 'done', closedAt: '2026-12-03T15:30:00Z', exitPrice: 130_000, outcome: 'manual', resultBrl: 0 });
    const noLevels = simulation({ id: 'none', stopLoss: null, takeProfit: null });
    const open = simulation({ id: 'open' });
    const ticks = [
      { symbol: 'WINZ26', price: 0, created_at: '2026-12-03T15:10:00Z' },
      { symbol: 'WINZ26', price: 130_300, created_at: 'invalid' },
      { symbol: 'WINZ26', price: 130_300, created_at: '2026-12-03T15:11:00Z' },
    ];
    expect(b3AutoCloseSimulations([already, noLevels], ticks)).toEqual([]);
    expect(b3AutoCloseSimulations([open], ticks).map((item) => item.id)).toEqual(['open']);
    // `openedAt` inválido nunca dispara saída.
    expect(b3AutoCloseSimulations([{ ...open, openedAt: 'invalid' }], ticks)).toEqual([]);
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
