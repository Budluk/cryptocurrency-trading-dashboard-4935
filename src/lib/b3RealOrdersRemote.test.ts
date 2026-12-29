import { describe, expect, it } from 'vitest';
import { B3_REAL_MIGRATION_PENDING_MESSAGE, isB3RealOrdersUnavailable } from './b3RealOrders';
import { b3RealOrderErrorMessage } from './b3RealOrdersRemote';

describe('b3RealOrdersRemote — erros amigáveis', () => {
  it('reconhece a migration de ordens reais pendente (tabelas e RPCs)', () => {
    const table = { code: 'PGRST205', message: "Could not find the table 'public.b3_real_orders' in the schema cache" };
    expect(isB3RealOrdersUnavailable(table)).toBe(true);
    expect(b3RealOrderErrorMessage(table)).toBe(B3_REAL_MIGRATION_PENDING_MESSAGE);
    expect(b3RealOrderErrorMessage(table)).toContain('20261227130000_b3_real_orders.sql');
    expect(isB3RealOrdersUnavailable({ code: '42P01', message: 'relation "public.b3_bridge_status" does not exist' })).toBe(true);
    expect(isB3RealOrdersUnavailable({ message: 'relation public.b3_real_orders does not exist' })).toBe(true);
    expect(isB3RealOrdersUnavailable({ code: 'PGRST202', message: 'Could not find the function public.b3_create_real_order(p_asset) in the schema cache' })).toBe(true);
    expect(isB3RealOrdersUnavailable({ status: 404, message: 'Not Found' })).toBe(true);
  });

  it('mantém as mensagens de regra de negócio e limita o tamanho', () => {
    const business = { code: 'P0001', message: 'Já existe uma ordem real aberta.' };
    expect(isB3RealOrdersUnavailable(business)).toBe(false);
    expect(b3RealOrderErrorMessage(business)).toBe('Já existe uma ordem real aberta.');
    expect(b3RealOrderErrorMessage(null)).toContain('Não foi possível concluir');
    expect(isB3RealOrdersUnavailable(null)).toBe(false);
    expect(isB3RealOrdersUnavailable('erro')).toBe(false);
    expect(b3RealOrderErrorMessage({ message: 'x'.repeat(500) })).toHaveLength(300);
  });

  it('não confunde outra tabela ausente (candles/sinais) com ordens reais', () => {
    expect(isB3RealOrdersUnavailable({ code: '42P01', message: 'relation "public.b3_candles_1m" does not exist' })).toBe(false);
    expect(isB3RealOrdersUnavailable({ code: 'PGRST205', message: "Could not find the table 'public.b3_quotes' in the schema cache" })).toBe(false);
  });
});
