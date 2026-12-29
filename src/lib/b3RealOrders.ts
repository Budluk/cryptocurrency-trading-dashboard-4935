/**
 * Ordens reais B3 (WIN/WDO): tipos, validações e textos do painel.
 *
 * Nada aqui envia ordem sozinho. O envio real pela ProfitDLL só acontece no
 * bridge local (tools/profit-rtd-bridge), com B3_REAL_TRADING=true e
 * roteamento ativo; o servidor reaplica as mesmas travas nas RPCs. O fluxo
 * assistido manual apenas monta o ticket para o usuário enviar no Profit Pro
 * e registrar a execução/saída aqui. Nenhuma senha ou chave passa por aqui.
 */

import type { B3Asset } from './b3Contracts';
import { B3_ASSETS, activeContract, b3BrtMinuteOfDay, b3SessionBounds, isB3SessionOpen, roundToB3Tick } from './b3Contracts';
import { B3_MAX_STOP_PCT, B3_RISK_PER_TRADE } from './b3Paper';
import { signalFreshness } from './dataFreshness';

/** Travas das ordens reais (espelham a migration 20261227130000_b3_real_orders.sql). */
export const B3_REAL_LIMITS = {
  contracts: 1,
  maxStopPct: B3_MAX_STOP_PCT,
  riskPerTrade: B3_RISK_PER_TRADE,
  maxDailyLossPct: 2,
  killLosses: 3,
  killPauseHours: 3,
  minCapitalBrl: 100,
  maxCapitalBrl: 10_000_000,
  bridgeFreshSeconds: 60,
  maxSignalAgeMinutes: 5,
} as const;

export type B3RealOrderMode = 'profitdll' | 'manual';

export type B3RealOrderStatus =
  | 'pending_send'
  | 'sending'
  | 'sent'
  | 'partially_filled'
  | 'filled'
  | 'cancel_pending'
  | 'canceling'
  | 'canceled'
  | 'rejected'
  | 'expired'
  | 'failed'
  | 'manual_pending'
  | 'open'
  | 'closed';

export const B3_ACTIVE_STATUSES: readonly B3RealOrderStatus[] = [
  'pending_send', 'sending', 'sent', 'partially_filled', 'filled',
  'cancel_pending', 'canceling', 'manual_pending', 'open',
];

export const B3_REAL_STATUS_LABELS: Record<B3RealOrderStatus, string> = {
  pending_send: 'Aguardando envio pelo bridge',
  sending: 'Enviando ao Profit Pro…',
  sent: 'Ordem aceita (aguardando execução)',
  partially_filled: 'Parcialmente executada',
  filled: 'Executada',
  cancel_pending: 'Cancelamento solicitado',
  canceling: 'Cancelando…',
  canceled: 'Cancelada',
  rejected: 'Rejeitada pela corretora',
  expired: 'Expirada',
  failed: 'Falha no envio',
  manual_pending: 'Aguardando você enviar no Profit Pro',
  open: 'Posição aberta',
  closed: 'Encerrada',
};

export const B3_REAL_MODE_LABELS: Record<B3RealOrderMode, string> = {
  profitdll: 'ProfitDLL (automático)',
  manual: 'Assistido manual (Profit Pro)',
};

export type B3BridgeAccount = {
  brokerId: number;
  accountId: string;
  subAccountId: string;
};

export type B3BridgeStatus = {
  realTradingEnabled: boolean;
  dllLoaded: boolean;
  dllConnected: boolean;
  brokerConnected: boolean;
  marketConnected: boolean;
  routingActivated: boolean;
  message: string | null;
  accounts: B3BridgeAccount[];
  updatedAt: string | null;
};

export const EMPTY_B3_BRIDGE_STATUS: B3BridgeStatus = {
  realTradingEnabled: false,
  dllLoaded: false,
  dllConnected: false,
  brokerConnected: false,
  marketConnected: false,
  routingActivated: false,
  message: null,
  accounts: [],
  updatedAt: null,
};

export type B3RealOrder = {
  id: string;
  signalId: string | null;
  mode: B3RealOrderMode;
  asset: B3Asset;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: 'LIMIT' | 'MARKET';
  contracts: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number | null;
  riskBrl: number | null;
  capitalBrl: number | null;
  status: B3RealOrderStatus;
  localOrderId: number | null;
  clOrderId: string | null;
  filledQuantity: number;
  avgFillPrice: number | null;
  exitPrice: number | null;
  exitAt: string | null;
  resultBrl: number | null;
  brokerMessage: string | null;
  confirmedByUser: boolean;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  filledAt: string | null;
  closedAt: string | null;
};

/** Linha crua de `public.b3_real_orders` (snake_case vindo do PostgREST). */
export type B3RealOrderRow = {
  id: string;
  signal_id: string | null;
  mode: string;
  asset: string;
  symbol: string;
  side: string;
  order_type: string;
  contracts: number;
  entry_price: number;
  stop_loss: number;
  take_profit: number | null;
  risk_brl: number | null;
  capital_brl: number | null;
  status: string;
  local_order_id: number | string | null;
  cl_order_id: string | null;
  filled_quantity: number;
  avg_fill_price: number | null;
  exit_price: number | null;
  exit_at: string | null;
  result_brl: number | null;
  broker_message: string | null;
  confirmed_by_user: boolean;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
  filled_at: string | null;
  closed_at: string | null;
};

/** Linha crua de `public.b3_bridge_status` (singleton id = 1). */
export type B3BridgeStatusRow = {
  id: number;
  real_trading_enabled: boolean;
  dll_loaded: boolean;
  dll_connected: boolean;
  broker_connected: boolean;
  market_connected: boolean;
  routing_activated: boolean;
  message: string | null;
  accounts: unknown;
  updated_at: string;
};

const STATUS_SET = new Set<string>(Object.keys(B3_REAL_STATUS_LABELS));
const num = (value: unknown): number | null => {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export function mapB3RealOrderRow(row: B3RealOrderRow): B3RealOrder | null {
  if (!row || typeof row.id !== 'string') return null;
  if (row.asset !== 'WIN' && row.asset !== 'WDO') return null;
  if (row.side !== 'BUY' && row.side !== 'SELL') return null;
  if (row.mode !== 'profitdll' && row.mode !== 'manual') return null;
  if (!STATUS_SET.has(row.status)) return null;
  const entryPrice = num(row.entry_price);
  const stopLoss = num(row.stop_loss);
  if (entryPrice == null || stopLoss == null) return null;
  return {
    id: row.id,
    signalId: row.signal_id ?? null,
    mode: row.mode,
    asset: row.asset,
    symbol: String(row.symbol ?? ''),
    side: row.side,
    orderType: row.order_type === 'MARKET' ? 'MARKET' : 'LIMIT',
    contracts: Number(row.contracts) || 1,
    entryPrice,
    stopLoss,
    takeProfit: num(row.take_profit),
    riskBrl: num(row.risk_brl),
    capitalBrl: num(row.capital_brl),
    status: row.status as B3RealOrderStatus,
    localOrderId: num(row.local_order_id),
    clOrderId: row.cl_order_id ?? null,
    filledQuantity: Number(row.filled_quantity) || 0,
    avgFillPrice: num(row.avg_fill_price),
    exitPrice: num(row.exit_price),
    exitAt: row.exit_at ?? null,
    resultBrl: num(row.result_brl),
    brokerMessage: row.broker_message ?? null,
    confirmedByUser: row.confirmed_by_user === true,
    createdAt: String(row.created_at ?? ''),
    updatedAt: String(row.updated_at ?? ''),
    sentAt: row.sent_at ?? null,
    filledAt: row.filled_at ?? null,
    closedAt: row.closed_at ?? null,
  };
}

export function mapB3BridgeStatusRow(row: B3BridgeStatusRow | null | undefined): B3BridgeStatus {
  if (!row) return { ...EMPTY_B3_BRIDGE_STATUS };
  const accounts: B3BridgeAccount[] = [];
  if (Array.isArray(row.accounts)) {
    for (const item of row.accounts) {
      if (!item || typeof item !== 'object') continue;
      const raw = item as Record<string, unknown>;
      const accountId = typeof raw.accountId === 'string' ? raw.accountId : typeof raw.account_id === 'string' ? raw.account_id : '';
      if (!accountId) continue;
      accounts.push({
        brokerId: Number(raw.brokerId ?? raw.broker_id ?? 0) || 0,
        accountId,
        subAccountId: typeof raw.subAccountId === 'string'
          ? raw.subAccountId
          : typeof raw.sub_account_id === 'string' ? raw.sub_account_id : '',
      });
    }
  }
  return {
    realTradingEnabled: row.real_trading_enabled === true,
    dllLoaded: row.dll_loaded === true,
    dllConnected: row.dll_connected === true,
    brokerConnected: row.broker_connected === true,
    marketConnected: row.market_connected === true,
    routingActivated: row.routing_activated === true,
    message: typeof row.message === 'string' ? row.message.slice(0, 300) : null,
    accounts,
    updatedAt: row.updated_at ?? null,
  };
}

/** Texto amigável quando a migration das ordens reais ainda não foi aplicada no Supabase. */
export const B3_REAL_MIGRATION_PENDING_MESSAGE =
  'As ordens reais ainda não estão ativas no servidor: falta aplicar a migration 20261227130000_b3_real_orders.sql no SQL Editor do Supabase. Cotações, gráficos e paper continuam funcionando normalmente.';

const B3_REAL_RELATION_RE = /\bb3_(?:real_orders|bridge_status|create_real_order|cancel_real_order|register_manual_fill|close_real_order)\b/i;
const MISSING_RELATION_RE = /does not exist|could not find|schema cache|not found|unknown (?:table|function)|404/i;

/**
 * Reconhece o erro do PostgREST/Supabase quando a migration das ordens reais
 * (tabelas b3_real_orders / b3_bridge_status ou RPCs b3_*_real_order) ainda
 * não foi aplicada. Outras tabelas ausentes (ex.: candles) não entram aqui.
 */
export function isB3RealOrdersUnavailable(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as {
    code?: unknown; message?: unknown; details?: unknown; hint?: unknown;
    status?: unknown; statusCode?: unknown;
  };
  const code = typeof e.code === 'string' ? e.code : '';
  const text = [e.message, e.details, e.hint]
    .filter((value): value is string => typeof value === 'string')
    .join(' ');
  const missingCode = code === '42P01' || code === 'PGRST205' || code === 'PGRST202';
  const status = Number(e.status ?? e.statusCode ?? (code === '404' ? 404 : 0));
  if (status === 404) return true;
  if (!text.trim()) return missingCode;
  if (!B3_REAL_RELATION_RE.test(text)) return false;
  return missingCode || MISSING_RELATION_RE.test(text);
}

export type B3BridgeFreshness = 'fresh' | 'stale' | 'missing';

export function b3BridgeFreshness(updatedAt: string | null, now = new Date()): B3BridgeFreshness {
  if (!updatedAt) return 'missing';
  const ms = Date.parse(updatedAt);
  if (!Number.isFinite(ms)) return 'missing';
  const age = now.getTime() - ms;
  return age >= 0 && age <= B3_REAL_LIMITS.bridgeFreshSeconds * 1000 ? 'fresh' : 'stale';
}

export type B3BridgeReadiness = {
  ready: boolean;
  freshness: B3BridgeFreshness;
  reason: string | null;
};

/** Só habilita a trilha ProfitDLL quando o bridge reporta flag ligada, DLL conectada e roteamento ativo. */
export function b3BridgeReadiness(status: B3BridgeStatus, now = new Date()): B3BridgeReadiness {
  const freshness = b3BridgeFreshness(status.updatedAt, now);
  if (freshness === 'missing') {
    return { ready: false, freshness, reason: 'Bridge local nunca reportou status. Inicie tools\\profit-rtd-bridge\\run.cmd com a ProfitDLL configurada.' };
  }
  if (freshness === 'stale') {
    return { ready: false, freshness, reason: 'Bridge local sem heartbeat recente (mais de 60 s). Verifique se ele está rodando.' };
  }
  if (!status.realTradingEnabled) {
    return { ready: false, freshness, reason: 'Ordens reais desligadas no bridge (B3_REAL_TRADING=true no bridge.env). Use o fluxo assistido manual.' };
  }
  if (!status.dllLoaded) {
    return { ready: false, freshness, reason: 'ProfitDLL.dll não carregada no bridge. Sem a DLL não há envio automático.' };
  }
  if (!status.dllConnected) {
    return { ready: false, freshness, reason: 'ProfitDLL sem login conectado (chave/usuário/senha de login).' };
  }
  if (!status.brokerConnected) {
    return { ready: false, freshness, reason: 'Corretora não conectada no roteamento do Profit Pro.' };
  }
  if (!status.routingActivated) {
    return { ready: false, freshness, reason: 'Roteamento não ativado (senha de roteamento validada no Profit Pro).' };
  }
  return { ready: true, freshness, reason: null };
}

export type B3RealOrderDraft = {
  asset: B3Asset;
  symbol: string;
  side: 'BUY' | 'SELL';
  mode: B3RealOrderMode;
  orderType: 'LIMIT' | 'MARKET';
  entryPrice: number;
  stopLoss: number;
  takeProfit: number | null;
  capital: number;
  signalAt?: string | null;
};

export type B3RealOrderGate =
  | { allowed: true; riskBrl: number; rewardBrl: number | null; rr: number | null; stopPct: number }
  | { allowed: false; reason: string };

const round2 = (value: number) => Math.round(value * 100) / 100;
const brl = (value: number) => value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Espelha as travas de b3_create_real_order antes de chamar a RPC (o servidor é a fonte da verdade). */
export function b3RealOrderGate(
  draft: B3RealOrderDraft,
  now = new Date(),
  bridge?: B3BridgeStatus,
): B3RealOrderGate {
  const { asset, side, mode, orderType, entryPrice, stopLoss, takeProfit, capital } = draft;
  if (asset !== 'WIN' && asset !== 'WDO') return { allowed: false, reason: 'Ativo inválido (use WIN ou WDO).' };
  if (side !== 'BUY' && side !== 'SELL') return { allowed: false, reason: 'Lado inválido (use compra ou venda).' };
  if (mode !== 'profitdll' && mode !== 'manual') return { allowed: false, reason: 'Modo inválido.' };
  if (orderType !== 'LIMIT' && orderType !== 'MARKET') return { allowed: false, reason: 'Tipo de ordem inválido.' };
  if (orderType === 'MARKET' && mode !== 'profitdll') {
    return { allowed: false, reason: 'No fluxo assistido manual use ordem limitada (LIMIT).' };
  }
  const contract = activeContract(asset, now);
  if (!contract || draft.symbol !== contract) {
    return { allowed: false, reason: `Use o contrato vigente (${contract ?? '—'}).` };
  }
  if (!isB3SessionOpen(now)) {
    return { allowed: false, reason: 'Pregão fechado (09:00–17:50 BRT em dias úteis; Cinzas abre 13:00).' };
  }
  const { tick, pointValue } = B3_ASSETS[asset];
  const aligned = (value: number) => Math.abs(value / tick - Math.round(value / tick)) < 1e-6;
  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(stopLoss) || stopLoss <= 0) {
    return { allowed: false, reason: 'Entrada e stop são obrigatórios e devem ser maiores que zero.' };
  }
  if (!aligned(entryPrice) || !aligned(stopLoss) || (takeProfit != null && !aligned(takeProfit))) {
    return { allowed: false, reason: asset === 'WIN' ? 'Preços do WIN devem ser múltiplos de 5 pontos.' : 'Preços do WDO devem ser múltiplos de 0,5 ponto.' };
  }
  if (side === 'BUY' && !(stopLoss < entryPrice)) return { allowed: false, reason: 'Na compra o stop precisa ficar abaixo da entrada.' };
  if (side === 'SELL' && !(stopLoss > entryPrice)) return { allowed: false, reason: 'Na venda o stop precisa ficar acima da entrada.' };
  if (takeProfit != null) {
    if (!Number.isFinite(takeProfit) || takeProfit <= 0) return { allowed: false, reason: 'Alvo inválido.' };
    if ((side === 'BUY' && takeProfit <= entryPrice) || (side === 'SELL' && takeProfit >= entryPrice)) {
      return { allowed: false, reason: 'O alvo precisa ficar do lado lucrativo da entrada.' };
    }
  }
  const dist = Math.abs(entryPrice - stopLoss);
  const stopPct = dist / entryPrice;
  if (stopPct > B3_REAL_LIMITS.maxStopPct) {
    return { allowed: false, reason: `Stop acima de 0,5% do preço (${(stopPct * 100).toFixed(3)}%). Aproxime o stop.` };
  }
  if (!Number.isFinite(capital) || capital < B3_REAL_LIMITS.minCapitalBrl || capital > B3_REAL_LIMITS.maxCapitalBrl) {
    return { allowed: false, reason: 'Capital fora da faixa permitida (R$ 100 a R$ 10.000.000).' };
  }
  const riskBrl = round2(dist * pointValue * B3_REAL_LIMITS.contracts);
  const budget = round2(capital * B3_REAL_LIMITS.riskPerTrade);
  if (riskBrl > budget + 0.000001) {
    return {
      allowed: false,
      reason: `Risco de ${brl(riskBrl)} por contrato excede 0,5% do capital (${brl(budget)}). Aproxime o stop ou aumente o capital.`,
    };
  }
  const rewardBrl = takeProfit != null ? round2(Math.abs(takeProfit - entryPrice) * pointValue) : null;
  const rr = rewardBrl != null && riskBrl > 0 ? rewardBrl / riskBrl : null;
  if (mode === 'profitdll') {
    if (!bridge) return { allowed: false, reason: 'Bridge local não reportou status. Use o fluxo assistido manual.' };
    const readiness = b3BridgeReadiness(bridge, now);
    if (!readiness.ready) return { allowed: false, reason: readiness.reason ?? 'Bridge local não está pronto para rotear ordens.' };
  }
  return { allowed: true, riskBrl, rewardBrl, rr: rr != null ? round2(rr) : null, stopPct };
}

/** Rotação para o tick do ativo (usada nos campos de preço do formulário). */
export function alignB3Price(asset: B3Asset, value: number): number {
  return roundToB3Tick(asset, value);
}

/** Rótulo curto da operação: "COMPRA 1 WIN WING27". */
export function b3RealOrderSideLabel(side: 'BUY' | 'SELL'): string {
  return side === 'BUY' ? 'COMPRA' : 'VENDA';
}

export function b3RealOrderTypeLabel(orderType: 'LIMIT' | 'MARKET'): string {
  return orderType === 'MARKET' ? 'a mercado' : 'limitada';
}

/**
 * Ticket em texto para o usuário lançar manualmente no Profit Pro (fluxo
 * assistido). Não contém senha nem chave; o usuário confere no Profit Pro.
 */
export function b3ManualTicket(order: Pick<B3RealOrder,
  'asset' | 'symbol' | 'side' | 'orderType' | 'entryPrice' | 'stopLoss' | 'takeProfit' | 'contracts'
>): string {
  const lines = [
    `${b3RealOrderSideLabel(order.side)} ${order.contracts} contrato(s) de ${order.symbol} (${B3_ASSETS[order.asset].name})`,
    `Ordem ${b3RealOrderTypeLabel(order.orderType)} a ${order.entryPrice}`,
    `Stop loss obrigatório: ${order.stopLoss}`,
  ];
  if (order.takeProfit != null) lines.push(`Alvo sugerido: ${order.takeProfit}`);
  lines.push('Envie no Profit Pro, registre a execução aqui e cadastre o stop na boleta.');
  return lines.join('\n');
}

/** Resultado bruto de referência de uma posição encerrada (1 contrato; sem emolumentos/IR). */
export function b3RealOrderResult(
  order: Pick<B3RealOrder, 'asset' | 'side' | 'contracts' | 'entryPrice' | 'avgFillPrice'>,
  exitPrice: number,
): number | null {
  if (!Number.isFinite(exitPrice) || exitPrice <= 0) return null;
  const basis = order.avgFillPrice ?? order.entryPrice;
  const points = (exitPrice - basis) * (order.side === 'BUY' ? 1 : -1);
  return round2(points * B3_ASSETS[order.asset].pointValue * order.contracts);
}

/** Resumo do horário do pregão para exibir no formulário (informativo). */
export function b3RealSessionHint(now = new Date()): string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(now);
  const bounds = b3SessionBounds(day);
  if (!bounds) return 'Pregão fechado hoje.';
  const minute = b3BrtMinuteOfDay(now);
  if (!isB3SessionOpen(now)) return `Pregão ${Math.floor(bounds.start / 60)}:00–17:50 BRT (fechado agora).`;
  return `Pregão aberto até 17:50 BRT (${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, '0')} agora).`;
}

/**
 * Aviso exibido quando o sinal de origem não está mais fresco (o formulário
 * não usa o sinal como gatilho automático; o usuário define os preços).
 */
export function b3RealSignalFreshnessNote(signalAt: string | null | undefined, now = new Date()): string | null {
  if (!signalAt) return null;
  const freshness = signalFreshness(signalAt, now.getTime());
  if (freshness === 'stale') return 'Sinal de origem com mais de 5 minutos — confira o preço atual no Profit Pro antes de enviar.';
  if (freshness === 'invalid') return 'Horário do sinal de origem inválido.';
  return null;
}
