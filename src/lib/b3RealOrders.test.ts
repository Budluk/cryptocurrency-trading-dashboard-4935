import { describe, expect, it } from 'vitest';
import {
  B3_REAL_STATUS_LABELS,
  b3BridgeFreshness,
  b3BridgeReadiness,
  b3ManualTicket,
  b3RealOrderGate,
  b3RealOrderResult,
  b3RealSessionHint,
  b3RealSignalFreshnessNote,
  mapB3BridgeStatusRow,
  mapB3RealOrderRow,
  type B3BridgeStatus,
  type B3BridgeStatusRow,
  type B3RealOrderDraft,
  type B3RealOrderRow,
} from './b3RealOrders';

// Segunda 28/12/2026, 12:00 BRT: pregão aberto; WING27 e WDOF27 vigentes.
const openNow = new Date('2026-12-28T15:00:00Z');
const sundayNow = new Date('2026-12-27T15:00:00Z');

const readyBridge = (patch: Partial<B3BridgeStatus> = {}): B3BridgeStatus => ({
  realTradingEnabled: true,
  dllLoaded: true,
  dllConnected: true,
  brokerConnected: true,
  marketConnected: true,
  routingActivated: true,
  message: null,
  accounts: [{ brokerId: 1, accountId: '12345', subAccountId: '1' }],
  updatedAt: '2026-12-28T14:59:30Z',
  ...patch,
});

const draft = (patch: Partial<B3RealOrderDraft> = {}): B3RealOrderDraft => ({
  asset: 'WIN',
  symbol: 'WING27',
  side: 'BUY',
  mode: 'manual',
  orderType: 'LIMIT',
  entryPrice: 58_000,
  stopLoss: 57_980,
  takeProfit: 58_050,
  capital: 5_000,
  ...patch,
});

describe('b3RealOrderGate', () => {
  it('aceita ticket manual válido no contrato vigente e pregão aberto', () => {
    const gate = b3RealOrderGate(draft(), openNow);
    expect(gate.allowed).toBe(true);
    if (gate.allowed) {
      expect(gate.riskBrl).toBe(4);
      expect(gate.rewardBrl).toBe(10);
      expect(gate.rr).toBe(2.5);
      expect(gate.stopPct).toBeLessThan(0.005);
    }
  });

  it('rejeita contrato fora da vigência', () => {
    const gate = b3RealOrderGate(draft({ symbol: 'WINZ26' }), openNow);
    expect(gate).toEqual({ allowed: false, reason: 'Use o contrato vigente (WING27).' });
  });

  it('rejeita pregão fechado (domingo)', () => {
    const gate = b3RealOrderGate(draft(), sundayNow);
    expect(gate.allowed).toBe(false);
  });

  it('rejeita stop do lado errado e alvo do lado errado', () => {
    expect(b3RealOrderGate(draft({ stopLoss: 58_020 }), openNow).allowed).toBe(false);
    expect(b3RealOrderGate(draft({ side: 'SELL', stopLoss: 57_980 }), openNow).allowed).toBe(false);
    expect(b3RealOrderGate(draft({ side: 'SELL', stopLoss: 58_020, takeProfit: 58_050 }), openNow).allowed).toBe(false);
    expect(b3RealOrderGate(draft({ side: 'SELL', stopLoss: 58_020, takeProfit: 57_950 }), openNow).allowed).toBe(true);
  });

  it('rejeita preço fora do tick', () => {
    expect(b3RealOrderGate(draft({ entryPrice: 58_003 }), openNow).allowed).toBe(false);
    expect(b3RealOrderGate(draft({ asset: 'WDO', symbol: 'WDOF27', entryPrice: 5_450.3, stopLoss: 5_449.5, takeProfit: 5_451.5 }), openNow).allowed).toBe(false);
    expect(b3RealOrderGate(draft({ asset: 'WDO', symbol: 'WDOF27', entryPrice: 5_450.5, stopLoss: 5_449.5, takeProfit: 5_451.5 }), openNow).allowed).toBe(true);
  });

  it('rejeita stop acima de 0,5% do preço', () => {
    const gate = b3RealOrderGate(draft({ entryPrice: 10_000, stopLoss: 9_940, capital: 1_000_000 }), openNow);
    expect(gate.allowed).toBe(false);
    if (!gate.allowed) expect(gate.reason).toContain('0,5% do preço');
  });

  it('rejeita risco acima de 0,5% do capital', () => {
    const gate = b3RealOrderGate(draft({ stopLoss: 57_950, capital: 1_000 }), openNow);
    // 50 pts * R$ 0,20 = R$ 10 > 0,5% de R$ 1.000 (R$ 5)
    expect(gate.allowed).toBe(false);
    if (!gate.allowed) expect(gate.reason).toContain('excede 0,5% do capital');
  });

  it('exige capital em faixa válida', () => {
    expect(b3RealOrderGate(draft({ capital: 50 }), openNow).allowed).toBe(false);
    expect(b3RealOrderGate(draft({ capital: 20_000_000 }), openNow).allowed).toBe(false);
  });

  it('manual só aceita LIMIT', () => {
    const gate = b3RealOrderGate(draft({ orderType: 'MARKET' }), openNow);
    expect(gate.allowed).toBe(false);
    if (!gate.allowed) expect(gate.reason).toContain('LIMIT');
  });

  it('ProfitDLL só habilita com bridge pronto, recente e flag ligada', () => {
    expect(b3RealOrderGate(draft({ mode: 'profitdll' }), openNow).allowed).toBe(false);
    expect(b3RealOrderGate(draft({ mode: 'profitdll' }), openNow, readyBridge({ realTradingEnabled: false })).allowed).toBe(false);
    expect(b3RealOrderGate(draft({ mode: 'profitdll' }), openNow, readyBridge({ updatedAt: '2026-12-28T14:00:00Z' })).allowed).toBe(false);
    expect(b3RealOrderGate(draft({ mode: 'profitdll' }), openNow, readyBridge({ routingActivated: false })).allowed).toBe(false);
    expect(b3RealOrderGate(draft({ mode: 'profitdll', orderType: 'MARKET' }), openNow, readyBridge()).allowed).toBe(true);
  });
});

describe('b3BridgeReadiness / freshness', () => {
  it('classifica frescor do heartbeat em 60 s', () => {
    expect(b3BridgeFreshness(null, openNow)).toBe('missing');
    expect(b3BridgeFreshness('2026-12-28T14:59:30Z', openNow)).toBe('fresh');
    expect(b3BridgeFreshness('2026-12-28T14:58:00Z', openNow)).toBe('stale');
    expect(b3BridgeFreshness('2026-12-28T15:00:01Z', openNow)).toBe('stale');
  });

  it('explica por que o bridge não está pronto', () => {
    expect(b3BridgeReadiness({ ...readyBridge(), updatedAt: null }, openNow).reason).toContain('nunca reportou');
    expect(b3BridgeReadiness(readyBridge({ updatedAt: '2026-12-28T14:50:00Z' }), openNow).reason).toContain('heartbeat');
    expect(b3BridgeReadiness(readyBridge({ realTradingEnabled: false }), openNow).reason).toContain('B3_REAL_TRADING');
    expect(b3BridgeReadiness(readyBridge({ dllLoaded: false }), openNow).reason).toContain('ProfitDLL.dll');
    expect(b3BridgeReadiness(readyBridge({ dllConnected: false }), openNow).reason).toContain('login');
    expect(b3BridgeReadiness(readyBridge({ brokerConnected: false }), openNow).reason).toContain('Corretora');
    expect(b3BridgeReadiness(readyBridge({ routingActivated: false }), openNow).reason).toContain('Roteamento');
    expect(b3BridgeReadiness(readyBridge(), openNow)).toMatchObject({ ready: true, reason: null, freshness: 'fresh' });
  });
});

describe('mapeamento de linhas', () => {
  it('mapeia b3_bridge_status com contas e tolera nulo', () => {
    const row: B3BridgeStatusRow = {
      id: 1,
      real_trading_enabled: true,
      dll_loaded: true,
      dll_connected: true,
      broker_connected: true,
      market_connected: false,
      routing_activated: true,
      message: 'ok',
      accounts: [{ brokerId: 1, accountId: '12345', subAccountId: '1' }, { brokerId: 2, account_id: '999' }, 'lixo'],
      updated_at: '2026-12-28T14:59:30Z',
    };
    const status = mapB3BridgeStatusRow(row);
    expect(status.accounts).toEqual([
      { brokerId: 1, accountId: '12345', subAccountId: '1' },
      { brokerId: 2, accountId: '999', subAccountId: '' },
    ]);
    expect(status.marketConnected).toBe(false);
    expect(mapB3BridgeStatusRow(null)).toMatchObject({ realTradingEnabled: false, accounts: [], updatedAt: null });
  });

  it('mapeia b3_real_orders e descarta linhas incoerentes', () => {
    const row: B3RealOrderRow = {
      id: 'ord-1',
      signal_id: null,
      mode: 'profitdll',
      asset: 'WDO',
      symbol: 'WDOF27',
      side: 'SELL',
      order_type: 'LIMIT',
      contracts: 1,
      entry_price: '5450.5' as unknown as number,
      stop_loss: 5456,
      take_profit: null,
      risk_brl: 11,
      capital_brl: 5000,
      status: 'sent',
      local_order_id: '123' as unknown as number,
      cl_order_id: null,
      filled_quantity: 0,
      avg_fill_price: null,
      exit_price: null,
      exit_at: null,
      result_brl: null,
      broker_message: 'Ordem aceita',
      confirmed_by_user: true,
      created_at: '2026-12-28T14:55:00Z',
      updated_at: '2026-12-28T14:55:01Z',
      sent_at: '2026-12-28T14:55:01Z',
      filled_at: null,
      closed_at: null,
    };
    const order = mapB3RealOrderRow(row);
    expect(order).toMatchObject({
      id: 'ord-1', mode: 'profitdll', asset: 'WDO', side: 'SELL', entryPrice: 5450.5,
      stopLoss: 5456, localOrderId: 123, status: 'sent', brokerMessage: 'Ordem aceita',
    });
    expect(B3_REAL_STATUS_LABELS[order!.status]).toBe('Ordem aceita (aguardando execução)');
    expect(mapB3RealOrderRow({ ...row, asset: 'PETR' as never })).toBeNull();
    expect(mapB3RealOrderRow({ ...row, status: 'desconhecido' })).toBeNull();
    expect(mapB3RealOrderRow({ ...row, stop_loss: null as never })).toBeNull();
  });
});

describe('ticket manual e resultado', () => {
  it('monta ticket claro sem segredos', () => {
    const ticket = b3ManualTicket({
      asset: 'WIN', symbol: 'WING27', side: 'BUY', orderType: 'LIMIT',
      entryPrice: 58_000, stopLoss: 57_980, takeProfit: 58_100, contracts: 1,
    });
    expect(ticket).toContain('COMPRA 1 contrato(s) de WING27');
    expect(ticket).toContain('limitada a 58000');
    expect(ticket).toContain('Stop loss obrigatório: 57980');
    expect(ticket).toContain('Alvo sugerido: 58100');
    expect(ticket).not.toMatch(/senha|password|chave/i);
  });

  it('calcula resultado bruto de referência', () => {
    expect(b3RealOrderResult({ asset: 'WIN', side: 'BUY', contracts: 1, entryPrice: 58_000, avgFillPrice: null }, 58_100)).toBe(20);
    expect(b3RealOrderResult({ asset: 'WDO', side: 'SELL', contracts: 1, entryPrice: 5_450.5, avgFillPrice: 5_451 }, 5_450.5)).toBe(5);
    expect(b3RealOrderResult({ asset: 'WIN', side: 'SELL', contracts: 1, entryPrice: 58_000, avgFillPrice: null }, 58_100)).toBe(-20);
    expect(b3RealOrderResult({ asset: 'WIN', side: 'BUY', contracts: 1, entryPrice: 58_000, avgFillPrice: null }, 0)).toBeNull();
  });

  it('dá dica de sessão e frescor do sinal', () => {
    expect(b3RealSessionHint(openNow)).toContain('Pregão aberto');
    expect(b3RealSessionHint(sundayNow)).toContain('fechado');
    expect(b3RealSignalFreshnessNote(null, openNow)).toBeNull();
    expect(b3RealSignalFreshnessNote('2026-12-28T14:58:00Z', openNow)).toBeNull();
    expect(b3RealSignalFreshnessNote('2026-12-28T14:40:00Z', openNow)).toContain('mais de 5 minutos');
  });
});
