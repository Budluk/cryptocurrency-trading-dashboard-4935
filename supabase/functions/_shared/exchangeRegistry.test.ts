import { describe, expect, it } from 'bun:test';
import {
  B3_CONTRACTS, B3_LATE_OPEN_DAYS, B3_SYMBOLS, exchangeCredentials, exchangeSummary, getExchangeSpec,
  isB3Symbol, isB3TradingDay, isExchangeLiveEnabled, isExpiredB3Symbol, normalizeSymbol, SUPPORTED_EXCHANGES,
} from './exchangeRegistry.ts';

const dia20 = new Date('2026-11-20T14:00:00Z');
const dia02 = new Date('2026-12-02T14:00:00Z');
const dia03 = new Date('2026-12-03T14:00:00Z');
const dia18 = new Date('2026-12-18T14:00:00Z');

describe('exchange registry', () => {
  it('registra Bybit, cinco exchanges, B3 e duas testnets', () => {
    expect(SUPPORTED_EXCHANGES.map((s) => s.id)).toEqual([
      'BYBIT', 'BINANCE', 'OKX', 'BITGET', 'KUCOIN', 'GATEIO', 'B3',
      'BYBIT_TESTNET', 'BINANCE_TESTNET',
    ]);
    expect(exchangeSummary()).toHaveLength(9);
  });

  it('testnets são paper: nunca habilitam ordem real', () => {
    for (const id of ['BYBIT_TESTNET', 'BINANCE_TESTNET'] as const) {
      const spec = getExchangeSpec(id)!;
      expect(spec.paper).toBe(true);
      expect(spec.supportsOrders).toBe(false);
      expect(isExchangeLiveEnabled(spec, () => 'true')).toBe(false);
      expect(exchangeSummary().find((s) => s.id === id)?.simulationOnly).toBe(true);
    }
  });

  it('registra contratos B3 gerados pela regra da bolsa, sem habilitar ordens', () => {
    const b3 = getExchangeSpec('B3')!;
    expect(b3.symbols).toEqual([...B3_SYMBOLS]);
    expect([...B3_SYMBOLS]).toContain('WING27');
    expect([...B3_SYMBOLS]).not.toContain('WINF27');
    const bySymbol = new Map(B3_CONTRACTS.map((c) => [c.symbol, c]));
    expect(bySymbol.get('WINZ26')).toEqual({ symbol: 'WINZ26', validFrom: '2026-01-01', expiresAt: '2026-12-16', ativo: true });
    expect(bySymbol.get('WDOZ26')).toEqual({ symbol: 'WDOZ26', validFrom: '2026-01-01', expiresAt: '2026-12-01', ativo: true });
    expect(bySymbol.get('WING27')).toEqual({ symbol: 'WING27', validFrom: '2026-12-17', expiresAt: '2027-02-17', ativo: true });
    expect(bySymbol.get('WINJ27')).toEqual({ symbol: 'WINJ27', validFrom: '2027-02-18', expiresAt: '2027-04-14', ativo: true });
    expect(bySymbol.get('WDOF27')).toEqual({ symbol: 'WDOF27', validFrom: '2026-12-02', expiresAt: '2027-01-04', ativo: true });
    expect(bySymbol.get('WDOG27')).toEqual({ symbol: 'WDOG27', validFrom: '2027-01-05', expiresAt: '2027-02-01', ativo: true });
    expect(bySymbol.get('WINZ29')?.expiresAt).toBe('2029-12-12');
    expect(bySymbol.get('WDOZ29')?.expiresAt).toBe('2029-12-03');
    expect(B3_CONTRACTS.every((c) => c.ativo && c.expiresAt >= c.validFrom)).toBe(true);
    // WIN só vence em meses pares (letras G, J, M, Q, V, Z) e não há buraco na agenda.
    for (const asset of ['WIN', 'WDO']) {
      const entries = B3_CONTRACTS.filter((c) => c.symbol.startsWith(asset)).sort((a, b) => a.validFrom.localeCompare(b.validFrom));
      expect(entries[0].validFrom).toBe('2026-01-01');
      for (let i = 1; i < entries.length; i += 1) {
        const previousEnd = Date.parse(`${entries[i - 1].expiresAt}T00:00:00Z`);
        const nextStart = Date.parse(`${entries[i].validFrom}T00:00:00Z`);
        expect(nextStart - previousEnd, `${entries[i - 1].symbol} → ${entries[i].symbol}`).toBe(86_400_000);
      }
      if (asset === 'WIN') {
        for (const entry of entries.filter((c) => c.symbol !== 'WINZ26')) {
          expect('GJMQVZ', entry.symbol).toContain(entry.symbol.charAt(3));
        }
      }
    }
    expect(b3.supportsOrders).toBe(false);
    expect(isExchangeLiveEnabled(b3, () => 'true')).toBe(false);
  });

  it('aceita somente contratos B3 vigentes na data informada (inclui feriados no cálculo)', () => {
    expect(isB3Symbol('WINZ26', dia20)).toBe(true);
    expect(isB3Symbol('WDOZ26', dia20)).toBe(true);
    expect(isB3Symbol('WDOF27', dia20)).toBe(false);
    expect(isB3Symbol('WING27', dia20)).toBe(false);
    expect(isB3Symbol('WDOZ26', dia02)).toBe(false);
    expect(isB3Symbol('WDOF27', dia02)).toBe(true);
    expect(isB3Symbol('WDOF27', dia03)).toBe(true);
    expect(isB3Symbol('WINZ26', dia18)).toBe(false);
    expect(isB3Symbol('WING27', dia18)).toBe(true);
    expect(isB3Symbol('wing27-perp', dia18)).toBe(true);
    expect(isB3Symbol('WINF27', dia20)).toBe(false);
    expect(isB3Symbol('WINF27', dia18)).toBe(false);
    expect(isB3Symbol('WINF27', new Date('2027-01-15T14:00:00Z'))).toBe(false);
    expect(isB3Symbol('WING27', new Date('2027-02-17T14:00:00Z'))).toBe(true);
    expect(isB3Symbol('WINJ27', new Date('2027-03-01T14:00:00Z'))).toBe(true);
    expect(isB3Symbol('WING27', new Date('2027-03-01T14:00:00Z'))).toBe(false);
    expect(isB3Symbol('WDOF27', new Date('2027-01-04T14:00:00Z'))).toBe(true);
    expect(isB3Symbol('WDOG27', new Date('2027-01-04T14:00:00Z'))).toBe(false);
    expect(isB3Symbol('WDOG27', new Date('2027-01-05T14:00:00Z'))).toBe(true);
    expect(isB3Symbol('WINZ25', dia20)).toBe(false);
    expect(isB3Symbol('WINZ25', dia18)).toBe(false);
    expect(isB3Symbol('WDOF26', dia20)).toBe(false);
    expect(isB3Symbol('WDOF26', dia18)).toBe(false);
    expect(isB3Symbol('BTCUSDT', dia20)).toBe(false);
    expect(isB3Symbol('WINZ26', new Date('invalid'))).toBe(false);
  });

  it('fecha feriados e vésperas na janela de pregão', () => {
    // 16/12/2026 é véspera de feriado? Não: é quarta de vencimento do WINZ26 (pregão normal).
    expect(isB3TradingDay('2026-12-16')).toBe(true);
    for (const day of ['2026-12-24', '2026-12-25', '2026-12-31', '2027-01-01', '2027-02-08', '2027-02-09',
      '2027-03-26', '2027-04-21', '2027-05-27', '2027-09-07', '2027-10-12', '2027-11-02', '2027-11-15',
      '2027-12-24', '2027-12-31']) {
      expect(isB3TradingDay(day), day).toBe(false);
    }
    // 09/07 e 25/01 são feriados de São Paulo: a B3 funciona.
    expect(isB3TradingDay('2027-07-09')).toBe(true);
    expect(isB3TradingDay('2027-01-25')).toBe(true);
    expect(isB3TradingDay('2026-12-21')).toBe(true);
    expect(B3_LATE_OPEN_DAYS.has('2027-02-10')).toBe(true);
    expect(B3_LATE_OPEN_DAYS.has('2026-02-18')).toBe(true);
  });

  it('mantém a rejeição explícita dos contratos legados', () => {
    expect(isExpiredB3Symbol('WINZ25')).toBe(true);
    expect(isExpiredB3Symbol('WDOF26')).toBe(true);
    expect(isExpiredB3Symbol('winz25-perp')).toBe(true);
    expect(isExpiredB3Symbol('WINZ26')).toBe(false);
    expect(isExpiredB3Symbol('WDOF27')).toBe(false);
  });

  it('normaliza símbolos por exchange', () => {
    expect(normalizeSymbol('OKX', 'btc/usdt-swap')).toBe('BTC-USDT-SWAP');
    expect(normalizeSymbol('GATEIO', 'btc-usdt')).toBe('BTC_USDT');
    expect(normalizeSymbol('BINANCE', 'btc/usdt')).toBe('BTCUSDT');
    expect(normalizeSymbol('B3', 'wing27-perp')).toBe('WING27');
  });

  it('credenciais nunca vêm de literal no código', () => {
    const spec = SUPPORTED_EXCHANGES.find((s) => s.id === 'OKX')!;
    const read = (name: string) => (name === 'OKX_API_KEY' ? 'k' : name === 'OKX_API_SECRET' ? 's' : 'p');
    expect(exchangeCredentials(spec, read)).toEqual({ key: 'k', secret: 's', passphrase: 'p' });
  });

  it('novas corretoras exigem opt-in e credenciais; B3 nunca habilita ordens', () => {
    const binance = SUPPORTED_EXCHANGES.find((s) => s.id === 'BINANCE')!;
    const b3 = SUPPORTED_EXCHANGES.find((s) => s.id === 'B3')!;
    const withKeys = (name: string) =>
      name === 'BINANCE_API_KEY' ? 'key' : name === 'BINANCE_API_SECRET' ? 'secret' : undefined;
    expect(isExchangeLiveEnabled(binance, withKeys)).toBe(false);
    expect(isExchangeLiveEnabled(binance, (name) =>
      name === 'BINANCE_ENABLE_LIVE' ? 'true' : withKeys(name))).toBe(true);
    expect(isExchangeLiveEnabled(b3, () => 'true')).toBe(false);
  });
});
