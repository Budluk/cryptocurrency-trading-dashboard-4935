// Trading chat assistant (served through bybit-trading, actions chat_*). Real
// orders require an explicit, signed confirmation; dry_run performs no writes.
import { aiFetch, webSearchFetch } from './aiRouter.ts';
import { TRADING_CHAT_SYSTEM } from './autonomousPrompt.ts';
import { RISK, clampLeverage, maxRiskQuantity } from './autonomousRisk.ts';
import { applyTradeResult, dailyReview, guardFromState } from './autonomousAgent.ts';
import { candlesFromBybitKlines, indicatorSummary } from './indicators.ts';
import { B3_CONTRACTS, isB3Symbol, isExpiredB3Symbol } from './exchangeRegistry.ts';

type Exec = (action: string, params?: Record<string, unknown>) => Promise<any>;
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const ANON_ID = '00000000-0000-0000-0000-000000000001';
export const LIMITS = {
  maxLeverage: RISK.maxLeverage,
  hardMaxLeverage: RISK.hardLeverageCap,
  maxStopPct: RISK.maxStopPct,
  maxRiskPct: RISK.maxRiskPct,
};
const SYSTEM = TRADING_CHAT_SYSTEM;
const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

// ---- Confirmação explícita e simulação --------------------------------------
// Nenhuma ordem real sem um token assinado pelo servidor (HMAC-SHA256 com a
// service role key) e nenhuma escrita quando dry_run=true. O token expira em 5 min
// e carrega os argumentos exatos da ação proposta, que são revalidados pelos
// gates no instante da confirmação.
const EXEC_TOOLS = new Set(['execute_order', 'execute_close', 'execute_set_stop']);
/** Ações que exigem confirmação assinada; inclui entrada e encerramento paper B3. */
const CONFIRM_TOOLS = new Set([...EXEC_TOOLS, 'open_b3_paper_trade', 'close_b3_paper_trade']);
const CONFIRM_TTL_MS = 5 * 60 * 1000;
const enc = new TextEncoder();
const dec = new TextDecoder();

export type ConfirmPayload = { tool: string; args: Record<string, unknown>; u: string; exp: number; id: string };
export type ToolContext = { dryRun: boolean; confirmation: ConfirmPayload | null };
export type PendingAction = { id: string; tool: string; args: Record<string, unknown>; summary: string };
export type ToolResult = {
  out: string;
  action?: {
    summary: string;
    ok: boolean;
    simulated?: boolean;
    tool?: string;
    args?: Record<string, unknown>;
  };
  pending?: PendingAction;
};

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function hmac(key: string, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}

function equalSig(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function isExecutionTool(name: string): boolean {
  return EXEC_TOOLS.has(name);
}

export function isConsumedConfirmation(status: unknown): boolean {
  return status === 'executed' || status === 'cancelled';
}

export function describeAction(name: string, a: Record<string, unknown>): string {
  if (name === 'execute_order') {
    const lev = clampLeverage(Number(a.leverage) || RISK.minLeverage);
    const side = a.side === 'Buy' ? 'COMPRA' : 'VENDA';
    return `${side} ${a.qty} ${a.symbol} ${a.orderType || 'Market'} ${lev}x SL ${a.stopLoss}${a.takeProfit ? ' TP ' + a.takeProfit : ''}`;
  }
  if (name === 'execute_close') return `FECHAR ${a.qty} ${a.symbol} (${a.side === 'Buy' ? 'comprada' : 'vendida'})`;
  if (name === 'execute_set_stop') return `AJUSTAR ${a.symbol}${a.stopLoss ? ' SL ' + a.stopLoss : ''}${a.takeProfit ? ' TP ' + a.takeProfit : ''}`;
  if (name === 'open_b3_paper_trade') {
    return `SIMULAR ENTRADA ${String(a.side ?? '').toUpperCase() === 'SELL' ? 'VENDA' : 'COMPRA'} ${a.contracts ?? 1}x ${a.symbol} (paper, sem ordem real)`;
  }
  if (name === 'close_b3_paper_trade') {
    return `ENCERRAR SIMULAÇÃO PAPER ${a.symbol ?? a.id ?? ''}${a.exit_price != null ? ' a ' + a.exit_price : ' no preço RTD'} (sem ordem real)`;
  }
  return name;
}

export function matchesConfirmation(c: ConfirmPayload | null, name: string, a: Record<string, unknown>): boolean {
  return !!c && c.tool === name && JSON.stringify(c.args) === JSON.stringify(a);
}

export async function makeConfirmationToken(p: ConfirmPayload, key: string): Promise<string> {
  const payload = b64url(enc.encode(JSON.stringify(p)));
  return `${payload}.${b64url(await hmac(key, payload))}`;
}

export async function verifyConfirmationToken(
  token: unknown, userId: string, key: string, now = Date.now()
): Promise<ConfirmPayload | null> {
  if (typeof token !== 'string') return null;
  const [payload, sig, extra] = token.split('.');
  if (!payload || !sig || extra) return null;
  if (!equalSig(sig, b64url(await hmac(key, payload)))) return null;
  try {
    const c = JSON.parse(dec.decode(unb64url(payload)));
    if (!c || c.u !== userId || !CONFIRM_TOOLS.has(c.tool)) return null;
    if (!c.args || typeof c.args !== 'object' || Array.isArray(c.args)) return null;
    if (!Number.isFinite(c.exp) || c.exp <= now || c.exp > now + CONFIRM_TTL_MS + 1000) return null;
    return c as ConfirmPayload;
  } catch { return null; }
}

// ---- B3 (WIN/WDO): leitura e recusa explícita de ordem real ----------------
// O chat nunca envia ordem real para a B3: a integração automática exigiria
// ProfitDLL/licença da Nelogica e a regra do projeto é B3 somente leitura,
// sinais e simulação paper. Qualquer execute_* com símbolo B3 é recusado antes
// de tocar na Bybit ou gerar pedido de confirmação.
export const B3_REFUSAL =
  'RECUSADO: ordens reais da B3 (WIN/WDO) não estão habilitadas neste chat. ' +
  'Nenhuma ordem foi enviada. O chat consulta cotações/candles do Profit Pro, sinais e notícias, ' +
  'simula entradas sobre candles reais (simulate_b3_entries) e registra simulação paper com confirmação ' +
  '(open_b3_paper_trade) — nunca ordem real. ' +
  'Ordem real automática exigiria ProfitDLL/licença da Nelogica; por enquanto o envio precisa ser manual no Profit Pro.';

export function isB3LikeSymbol(symbol: unknown): boolean {
  if (typeof symbol !== 'string') return false;
  const upper = symbol.trim().toUpperCase();
  if (!upper) return false;
  return isB3Symbol(upper) || isExpiredB3Symbol(upper)
    || /^(WIN|WDO)[FGHJKMNQUVXZ]\d{2}(?:[-:]|$)/.test(upper);
}

export function b3ExecutionRefusal(name: string, args: Record<string, unknown>): string | null {
  if (!EXEC_TOOLS.has(name)) return null;
  if (isB3LikeSymbol(args.symbol) || String(args.exchange ?? '').toUpperCase() === 'B3') return B3_REFUSAL;
  return null;
}

/** R$ por ponto de cada contrato B3 (WIN mini índice, WDO mini dólar). */
export function b3PointValue(symbol: unknown): number | null {
  const upper = String(symbol ?? '').trim().toUpperCase();
  if (upper.startsWith('WIN')) return 0.2;
  if (upper.startsWith('WDO')) return 10;
  return null;
}

export function b3BridgeFreshness(updatedAt: unknown, now = Date.now()): { bridgeActive: boolean; ageSeconds: number | null } {
  const t = Date.parse(String(updatedAt ?? ''));
  if (!Number.isFinite(t)) return { bridgeActive: false, ageSeconds: null };
  const ageSeconds = Math.max(0, Math.round((now - t) / 1000));
  return { bridgeActive: ageSeconds <= 90, ageSeconds };
}

/** Limite para alertar queda do bridge/Profit Pro (2 min sem heartbeat). */
export const B3_BRIDGE_ALERT_SECONDS = 120;

/**
 * Monitoramento do bridge: ativo até 90 s, atrasado até 2 min e offline
 * (com alerta) acima de 2 min sem gravação em b3_quotes.
 */
export function b3BridgeMonitor(
  updatedAt: unknown, now = Date.now(),
): { status: 'ativo' | 'atrasado' | 'offline'; ageSeconds: number | null; alert: boolean } {
  const t = Date.parse(String(updatedAt ?? ''));
  if (!Number.isFinite(t)) return { status: 'offline', ageSeconds: null, alert: true };
  const ageSeconds = Math.max(0, Math.round((now - t) / 1000));
  if (ageSeconds <= 90) return { status: 'ativo', ageSeconds, alert: false };
  if (ageSeconds <= B3_BRIDGE_ALERT_SECONDS) return { status: 'atrasado', ageSeconds, alert: false };
  return { status: 'offline', ageSeconds, alert: true };
}

// ---- Regras B3 espelhadas do painel (src/lib/b3Contracts.ts e b3Paper.ts) -----
// Tudo abaixo é paper: nenhuma ordem é enviada nem gravada como execução real.
const B3_HOLIDAYS = new Set([
  '2026-01-01', '2026-02-16', '2026-02-17', '2026-04-03', '2026-04-21', '2026-05-01',
  '2026-06-04', '2026-09-07', '2026-10-12', '2026-11-02', '2026-11-20',
  '2026-12-24', '2026-12-25', '2026-12-31',
  '2027-01-01', '2027-02-08', '2027-02-09', '2027-03-26', '2027-04-21', '2027-05-01',
  '2027-05-27', '2027-09-07', '2027-10-12', '2027-11-02', '2027-11-15', '2027-11-20',
  '2027-12-24', '2027-12-25', '2027-12-31',
  '2028-01-01', '2028-02-28', '2028-02-29', '2028-04-14', '2028-04-21', '2028-05-01',
  '2028-06-15', '2028-09-07', '2028-10-12', '2028-11-02', '2028-11-15', '2028-11-20',
  '2028-12-24', '2028-12-25', '2028-12-31',
  '2029-01-01', '2029-02-12', '2029-02-13', '2029-03-30', '2029-04-21', '2029-05-01',
  '2029-05-31', '2029-09-07', '2029-10-12', '2029-11-02', '2029-11-15', '2029-11-20',
  '2029-12-24', '2029-12-25', '2029-12-31',
]);
const B3_LATE_OPEN_DAYS = new Set(['2026-02-18', '2027-02-10', '2028-03-01', '2029-02-14']);
const B3_BLOCKED_UTC_HOURS = new Set([0, 13, 21]);
const B3_RISK_PER_TRADE = 0.005;
const B3_MAX_STOP_PCT = 0.005;
const B3_DAILY_LOSS_PCT = 2;
const B3_MIN_CONFIDENCE = 80;

export function b3BrtParts(now = new Date()): { day: string; minute: number } {
  const d = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(d.getTime())) return { day: '', minute: NaN };
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return { day: `${g('year')}-${g('month')}-${g('day')}`, minute: Number(g('hour')) * 60 + Number(g('minute')) };
}

export function b3SessionOpen(now = new Date()): boolean {
  const { day, minute } = b3BrtParts(now);
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  if (weekday < 1 || weekday > 5 || B3_HOLIDAYS.has(day)) return false;
  return minute >= (B3_LATE_OPEN_DAYS.has(day) ? 780 : 540) && minute <= 1070;
}

export function b3ActiveContract(asset: 'WIN' | 'WDO', now = new Date()): string | null {
  const day = b3BrtParts(now).day;
  return B3_CONTRACTS.find((c) =>
    c.ativo && c.symbol.startsWith(asset) && day >= c.validFrom && day <= c.expiresAt,
  )?.symbol ?? null;
}

export function b3RoundToTick(asset: 'WIN' | 'WDO', price: number): number {
  return asset === 'WIN' ? Math.round(price / 5) * 5 : Math.round(price * 2) / 2;
}

// Custos e travas extras (espelham src/lib/b3Paper.ts e src/lib/b3Contracts.ts).
const B3_EMOLUMENTS: Record<'WIN' | 'WDO', number> = { WIN: 0.25, WDO: 0.2 };
const B3_SLIPPAGE_TICKS = 1;
const B3_IR_RATE = 0.2;
const B3_FIRST_MINUTES = 5;
const B3_LAST_MINUTES = 5;
const B3_STOP_COOLDOWN_MIN = 15;
const b3Round2 = (v: number) => Math.round(v * 100) / 100;
const b3Round1 = (v: number) => Math.round(v * 10) / 10;
const b3TickSize = (asset: 'WIN' | 'WDO') => asset === 'WIN' ? 5 : 0.5;

/** Preço com slippage adverso de 1 tick na entrada ou na saída. */
export function b3AdverseFill(
  asset: 'WIN' | 'WDO', side: 'BUY' | 'SELL', price: number, action: 'entry' | 'exit',
  ticks = B3_SLIPPAGE_TICKS,
): number {
  if (!(price > 0) || !Number.isFinite(price)) return price;
  const step = b3TickSize(asset) * Math.max(0, ticks);
  const up = (action === 'entry' && side === 'BUY') || (action === 'exit' && side === 'SELL');
  return b3RoundToTick(asset, up ? price + step : price - step);
}

/** Resultado líquido de uma operação paper: slippage de saída + emolumentos B3 + IR 20%. */
export function b3NetTradeResult(
  asset: 'WIN' | 'WDO', side: 'BUY' | 'SELL', entryPrice: number, exitPrice: number,
  contracts: number, pv: number,
): { exitFillPrice: number; pontos: number; brutoBrl: number; emolumentosBrl: number; irBrl: number; liquidoBrl: number } {
  const n = Math.max(1, Math.floor(contracts) || 1);
  const exitFillPrice = b3AdverseFill(asset, side, exitPrice, 'exit');
  const pontos = (exitFillPrice - entryPrice) * (side === 'BUY' ? 1 : -1);
  const brutoBrl = pontos * pv * n;
  const emolumentosBrl = b3Round2(B3_EMOLUMENTS[asset] * n * 2);
  const irBrl = b3Round2(Math.max(0, brutoBrl - emolumentosBrl) * B3_IR_RATE);
  return {
    exitFillPrice,
    pontos: b3Round2(pontos),
    brutoBrl: b3Round2(brutoBrl),
    emolumentosBrl,
    irBrl,
    liquidoBrl: b3Round2(brutoBrl - emolumentosBrl - irBrl),
  };
}

/** Véspera de feriado em dia útil (ex.: 24/12 e 31/12): liquidez reduzida. */
export function b3HolidayEve(day: string): boolean {
  const t = Date.parse(`${day}T12:00:00Z`);
  if (!Number.isFinite(t)) return false;
  const wd = new Date(t).getUTCDay();
  if (wd < 1 || wd > 5 || B3_HOLIDAYS.has(day)) return false;
  const next = new Date(t + 86_400_000).toISOString().slice(0, 10);
  const nextWd = new Date(`${next}T12:00:00Z`).getUTCDay();
  // Só conta quando o dia seguinte é um dia útil que não terá pregão (feriado).
  return nextWd >= 1 && nextWd <= 5 && B3_HOLIDAYS.has(next);
}

/** Travas de horário/calendário do paper: primeiros/últimos 5 min, janela de baixa liquidez e véspera de feriado. */
export function b3PaperTimeGate(now: Date): string | null {
  const { day, minute } = b3BrtParts(now);
  const wd = new Date(`${day}T12:00:00Z`).getUTCDay();
  if (wd < 1 || wd > 5 || B3_HOLIDAYS.has(day)) return 'Pregão fechado (09:00–17:50 BRT) — não é entrada atual.';
  const start = B3_LATE_OPEN_DAYS.has(day) ? 780 : 540;
  if (minute < start || minute > 1070) return 'Pregão fechado (09:00–17:50 BRT) — não é entrada atual.';
  if (B3_BLOCKED_UTC_HOURS.has(now.getUTCHours())) return 'Horário bloqueado pelo robô (baixa liquidez); tente fora da janela.';
  if (minute < start + B3_FIRST_MINUTES) return 'Primeiros 5 minutos do pregão: formação de preço/leilão — aguarde a abertura estabilizar.';
  if (minute > 1070 - B3_LAST_MINUTES) return 'Últimos 5 minutos do pregão: evitar entrada perto do fechamento.';
  if (b3HolidayEve(day)) return 'Véspera de feriado: liquidez reduzida — paper bloqueado hoje.';
  return null;
}

const b3AssetOf = (symbol: string): 'WIN' | 'WDO' => symbol.startsWith('WDO') ? 'WDO' : 'WIN';
const b3Mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / (a.length || 1);
const b3Std = (a: number[]) => { const m = b3Mean(a); return Math.sqrt(b3Mean(a.map((v) => (v - m) ** 2))); };
function b3Ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  let e = values[0] ?? 0;
  return values.map((v) => (e = v * k + e * (1 - k)));
}
const b3Num = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export type B3BacktestTrade = {
  side: 'BUY' | 'SELL'; entrada: number; stop: number; alvo: number; contratos: number;
  abertura: string; fechamento: string; resultado: 'target' | 'stop' | 'open';
  pontos: number; brl: number; brutoBrl: number; emolumentosBrl: number; irBrl: number;
  riscoPorContrato: number; ambiguo: boolean;
};

/**
 * Backtest determinístico de entradas paper sobre candles reais de 1 min.
 * Uma posição por vez, stop primeiro se stop e alvo tocarem no mesmo candle,
 * risco de 0,5% do capital, stop máximo de 0,5% do preço e kill switch de 3 perdas.
 */
export function b3BacktestEntries(
  candles: any[], symbol: string,
  opts: { strategy?: unknown; stopPoints?: unknown; rr?: unknown; capital?: unknown; limit?: unknown } = {},
) {
  const asset = b3AssetOf(symbol);
  const pv = b3PointValue(symbol) ?? (asset === 'WIN' ? 0.2 : 10);
  const limit = Math.min(Math.max(b3Num(opts.limit) ?? 120, 30), 500);
  const rows = [...(candles ?? [])]
    .filter((c) => [c?.open, c?.high, c?.low, c?.close].every((v) => (b3Num(v) ?? 0) > 0))
    .sort((a, b) => String(a.bucket_start).localeCompare(String(b.bucket_start)))
    .slice(-limit);
  const strategy = ['breakout', 'pullback', 'cruzamento', 'reversao'].includes(String(opts.strategy))
    ? String(opts.strategy) : 'pullback';
  const rr = Math.min(Math.max(b3Num(opts.rr) ?? 2, 1), 4);
  const capital = Math.min(Math.max(b3Num(opts.capital) ?? 10000, 1000), 10_000_000);
  const stopBase = Math.max(b3Num(opts.stopPoints) ?? (asset === 'WIN' ? 150 : 3), asset === 'WIN' ? 5 : 0.5);
  const closes = rows.map((c) => Number(c.close));
  const ema5 = b3Ema(closes, 5);
  const ema20 = b3Ema(closes, 20);
  let lacunas = 0, candlesInvalidos = 0;
  for (let i = 1; i < rows.length; i++) {
    const d = (Date.parse(rows[i].bucket_start) - Date.parse(rows[i - 1].bucket_start)) / 60000;
    if (!Number.isFinite(d) || d !== 1) lacunas++;
    const c = rows[i];
    if (!(Number(c.high) >= Math.max(Number(c.open), Number(c.close)) &&
          Number(c.low) <= Math.min(Number(c.open), Number(c.close)))) candlesInvalidos++;
  }

  const trades: B3BacktestTrade[] = [];
  let cooldownUntil = -1, stopCooldownUntil = -1, streak = 0, kills = 0, dailyBrl = 0, dailyHalted = false;
  let day = rows.length ? b3BrtParts(new Date(rows[0].bucket_start)).day : '';
  for (let i = 21; i < rows.length - 1 && !dailyHalted; i++) {
    const rowDate = new Date(rows[i].bucket_start);
    const { day: rowDay, minute: rowMinute } = b3BrtParts(rowDate);
    if (rowDay !== day) { day = rowDay; dailyBrl = 0; streak = 0; }
    if (i < cooldownUntil || i < stopCooldownUntil) continue;
    // Travas espelhadas do painel: dia útil, sem véspera de feriado, fora dos
    // primeiros/últimos 5 min, fora da janela de baixa liquidez (horas UTC).
    const rowWeekday = new Date(`${rowDay}T12:00:00Z`).getUTCDay();
    if (rowWeekday < 1 || rowWeekday > 5 || B3_HOLIDAYS.has(rowDay) || b3HolidayEve(rowDay)) continue;
    const rowStart = B3_LATE_OPEN_DAYS.has(rowDay) ? 780 : 540;
    if (rowMinute < rowStart + B3_FIRST_MINUTES || rowMinute > 1070 - B3_LAST_MINUTES) continue;
    if (B3_BLOCKED_UTC_HOURS.has(rowDate.getUTCHours())) continue;
    const c = rows[i], p = Number(c.close);
    const win20 = closes.slice(i - 20, i + 1);
    const m = b3Mean(win20), s = b3Std(win20);
    const prevHigh = Math.max(...rows.slice(i - 5, i).map((r) => Number(r.high)));
    const prevLow = Math.min(...rows.slice(i - 5, i).map((r) => Number(r.low)));
    let side: 'BUY' | 'SELL' | null = null;
    if (strategy === 'breakout') {
      if (p > prevHigh && p > ema20[i]) side = 'BUY';
      else if (p < prevLow && p < ema20[i]) side = 'SELL';
    } else if (strategy === 'pullback') {
      if (Number(c.low) <= ema20[i] && p > ema20[i] && p > ema5[i]) side = 'BUY';
      else if (Number(c.high) >= ema20[i] && p < ema20[i] && p < ema5[i]) side = 'SELL';
    } else if (strategy === 'cruzamento') {
      if (ema5[i - 1] <= ema20[i - 1] && ema5[i] > ema20[i]) side = 'BUY';
      else if (ema5[i - 1] >= ema20[i - 1] && ema5[i] < ema20[i]) side = 'SELL';
    } else if (strategy === 'reversao') {
      if (p < m - 1.5 * s && p > Number(rows[i - 1].close)) side = 'BUY';
      else if (p > m + 1.5 * s && p < Number(rows[i - 1].close)) side = 'SELL';
    }
    if (!side) continue;
    // Entrada com slippage adverso de 1 tick; stop/alvo e risco saem do preço preenchido.
    const entry = b3AdverseFill(asset, side, p, 'entry');
    const dist = Math.min(stopBase, entry * B3_MAX_STOP_PCT);
    const stop = b3RoundToTick(asset, side === 'BUY' ? entry - dist : entry + dist);
    const riskPerContract = Math.abs(entry - stop) * pv;
    if (!(riskPerContract > 0)) { candlesInvalidos++; continue; }
    const target = b3RoundToTick(asset, side === 'BUY' ? entry + Math.abs(entry - stop) * rr : entry - Math.abs(entry - stop) * rr);
    const contracts = Math.max(1, Math.min(20, Math.floor((capital * B3_RISK_PER_TRADE) / riskPerContract)));
    let outcome: 'target' | 'stop' | 'open' = 'open';
    let exit = Number(closes[closes.length - 1]), exitIdx = rows.length - 1, ambiguo = false;
    for (let j = i + 1; j < rows.length; j++) {
      const n = rows[j];
      const hitStop = side === 'BUY' ? Number(n.low) <= stop : Number(n.high) >= stop;
      const hitTarget = side === 'BUY' ? Number(n.high) >= target : Number(n.low) <= target;
      if (hitStop && hitTarget) ambiguo = true;
      if (hitStop) { outcome = 'stop'; exit = stop; exitIdx = j; break; }
      if (hitTarget) { outcome = 'target'; exit = target; exitIdx = j; break; }
    }
    const net = b3NetTradeResult(asset, side, entry, exit, contracts, pv);
    const brl = net.liquidoBrl;
    trades.push({
      side, entrada: entry, stop, alvo: target, contratos: contracts,
      abertura: rows[i].bucket_start, fechamento: rows[exitIdx].bucket_start,
      resultado: outcome, pontos: net.pontos, brl,
      brutoBrl: net.brutoBrl, emolumentosBrl: net.emolumentosBrl, irBrl: net.irBrl,
      riscoPorContrato: Math.round(riskPerContract * 100) / 100, ambiguo,
    });
    dailyBrl += brl;
    streak = brl < 0 ? streak + 1 : 0;
    if (dailyBrl <= -(capital * B3_DAILY_LOSS_PCT / 100)) dailyHalted = true;
    if (outcome === 'stop') stopCooldownUntil = exitIdx + B3_STOP_COOLDOWN_MIN;
    if (streak >= 3) { kills++; cooldownUntil = exitIdx + 180; streak = 0; }
    i = exitIdx;
  }
  const wins = trades.filter((t) => t.brl > 0);
  const losses = trades.filter((t) => t.brl < 0);
  let peak = 0, maxDd = 0, run = 0, maxStreak = 0, curStreak = 0;
  for (const t of trades) {
    run += t.brl;
    peak = Math.max(peak, run);
    maxDd = Math.min(maxDd, run - peak);
    curStreak = t.brl < 0 ? curStreak + 1 : 0;
    maxStreak = Math.max(maxStreak, curStreak);
  }
  const liquidoBrl = b3Round2(trades.reduce((s, t) => s + t.brl, 0));
  const brutoBrl = b3Round2(trades.reduce((s, t) => s + t.brutoBrl, 0));
  const emolumentosBrl = b3Round2(trades.reduce((s, t) => s + t.emolumentosBrl, 0));
  const irBrl = b3Round2(trades.reduce((s, t) => s + t.irBrl, 0));
  const winsSum = wins.reduce((s, t) => s + t.brl, 0);
  const lossesSum = Math.abs(losses.reduce((s, t) => s + t.brl, 0));
  const profitFactor = lossesSum > 0 ? b3Round2(winsSum / lossesSum) : null;
  const expectativaBrl = trades.length ? b3Round2(liquidoBrl / trades.length) : null;

  // Resumo diário (BRT) e % de dias positivos.
  const byDay = new Map<string, number>();
  for (const t of trades) {
    const d = b3BrtParts(new Date(t.abertura)).day;
    byDay.set(d, (byDay.get(d) ?? 0) + t.brl);
  }
  const dias = [...byDay.values()];
  const diasPositivosPct = dias.length ? b3Round1((dias.filter((v) => v > 0).length / dias.length) * 100) : null;

  // Desempenho por horário de abertura (hora BRT).
  const byHour = new Map<number, { trades: number; liquidoBrl: number; acertos: number }>();
  for (const t of trades) {
    const h = Math.floor(b3BrtParts(new Date(t.abertura)).minute / 60);
    const g = byHour.get(h) ?? { trades: 0, liquidoBrl: 0, acertos: 0 };
    g.trades += 1;
    g.liquidoBrl = b3Round2(g.liquidoBrl + t.brl);
    if (t.brl > 0) g.acertos += 1;
    byHour.set(h, g);
  }
  const porHorario = [...byHour.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([hour, g]) => ({
      hora: `${String(hour).padStart(2, '0')}h BRT`, trades: g.trades, liquidoBrl: g.liquidoBrl,
      taxaAcertoPct: g.trades ? b3Round1((g.acertos / g.trades) * 100) : null,
    }));

  // Walk-forward simples: primeira metade (amostra) x segunda metade (validação).
  const halfMetrics = (list: B3BacktestTrade[]) => {
    const w = list.filter((t) => t.brl > 0);
    const l = list.filter((t) => t.brl < 0);
    const net = b3Round2(list.reduce((s, t) => s + t.brl, 0));
    const lSum = Math.abs(l.reduce((s, t) => s + t.brl, 0));
    return {
      entradas: list.length,
      liquidoBrl: net,
      taxaAcertoPct: list.length ? b3Round1((w.length / list.length) * 100) : null,
      expectativaBrl: list.length ? b3Round2(net / list.length) : null,
      profitFactor: lSum > 0 ? b3Round2(w.reduce((s, t) => s + t.brl, 0) / lSum) : null,
    };
  };
  const half = Math.floor(trades.length / 2);
  const walkForward = trades.length >= 2
    ? { primeiraMetade: halfMetrics(trades.slice(0, half)), segundaMetade: halfMetrics(trades.slice(half)) }
    : null;

  return {
    simbolo: symbol, estrategia: strategy, rr, stopBase, capital,
    velas: rows.length, de: rows[0]?.bucket_start ?? null, ate: rows[rows.length - 1]?.bucket_start ?? null,
    lacunas, candlesInvalidos,
    entradas: trades.length, acertos: wins.length, stops: losses.length,
    abertas: trades.filter((t) => t.resultado === 'open').length,
    taxaAcerto: trades.length ? Math.round((wins.length / trades.length) * 1000) / 10 : null,
    liquidoBrl, brutoBrl, emolumentosBrl, irBrl,
    expectativaBrl, profitFactor, diasPositivosPct,
    piorPerdaBrl: losses.length ? Math.min(...losses.map((t) => t.brl)) : 0,
    drawdownMaxBrl: Math.round(maxDd * 100) / 100,
    maiorSequenciaPerdas: maxStreak, killSwitchAcionado: kills, limiteDiarioAtingido: dailyHalted,
    porHorario, walkForward,
    operacoes: trades.slice(-12),
    aviso: 'Backtest paper sobre candles reais do Profit Pro; sem ordens nem gravações. Resultado líquido com slippage de 1 tick por lado, emolumentos B3 e IR day trade de 20%; travas de horário/calendário e cooldown pós-stop espelham o painel. Amostra curta não garante resultado futuro.',
  };
}

export type B3PaperEntryArgs = {
  symbol?: unknown; side?: unknown; entry_price?: unknown; stop_loss?: unknown; take_profit?: unknown;
  stop_points?: unknown; rr?: unknown; contracts?: unknown; confidence?: unknown; capital?: unknown;
};

/** Valida uma entrada paper replicando os gates do painel (b3Paper.ts). */
export function b3PaperEntryCheck(params: {
  args: B3PaperEntryArgs; quote: any; history: any[]; now?: Date;
}) {
  const now = params.now ?? new Date();
  const { args, quote, history } = params;
  const symbol = String(args.symbol ?? quote?.symbol ?? '').trim().toUpperCase();
  const asset = symbol.startsWith('WDO') ? 'WDO' : 'WIN';
  const pv = b3PointValue(symbol);
  if (!pv || !/^(WIN|WDO)[A-Z]\d{2}$/.test(symbol)) return { allowed: false as const, reason: 'Símbolo B3 inválido (use o contrato ativo, ex.: WING27 ou WDOF27).' };
  if (!isB3Symbol(symbol, now)) return { allowed: false as const, reason: `Contrato ${symbol} fora da vigência (ativo: ${b3ActiveContract(asset, now) ?? '—'}).` };
  const timeBlock = b3PaperTimeGate(now);
  if (timeBlock) return { allowed: false as const, reason: timeBlock };

  const qPrice = b3Num(quote?.price);
  const fresh = b3BridgeFreshness(quote?.updated_at, now.getTime());
  if (!qPrice || qPrice <= 0 || !fresh.bridgeActive) {
    return { allowed: false as const, reason: 'Cotação RTD do Profit Pro ausente ou com mais de 90 s — não simule entrada sem preço ao vivo.' };
  }
  const price = args.entry_price != null ? b3Num(args.entry_price) : qPrice;
  if (!price || price <= 0) return { allowed: false as const, reason: 'Preço de entrada inválido.' };
  if (Math.abs(price - qPrice) / qPrice > 0.005) {
    return { allowed: false as const, reason: `Preço informado diverge mais de 0,5% da cotação ao vivo (${qPrice}); use o preço do Profit Pro.` };
  }
  const side = String(args.side ?? '').trim().toUpperCase();
  if (side !== 'BUY' && side !== 'SELL') return { allowed: false as const, reason: 'Informe side BUY (compra) ou SELL (venda).' };
  const confidence = args.confidence != null ? b3Num(args.confidence) : B3_MIN_CONFIDENCE;
  if (confidence == null || confidence < B3_MIN_CONFIDENCE || confidence > 100) {
    return { allowed: false as const, reason: `Confiança mínima de ${B3_MIN_CONFIDENCE}% para simular entrada.` };
  }

  const capital = Math.min(Math.max(b3Num(args.capital) ?? 10000, 1000), 10_000_000);
  const riskBudget = capital * B3_RISK_PER_TRADE;
  const maxStopDist = price * B3_MAX_STOP_PCT;
  const maxBudgetDist = riskBudget / pv;
  const tick = asset === 'WIN' ? 5 : 0.5;
  // Ao não informar stop, enquadra o stop no menor dos dois tetos:
  // 0,5% do preço e risco de 0,5% do capital para 1 contrato.
  const fitTick = (raw: number) => side === 'BUY'
    ? Math.ceil(raw / tick) * tick
    : Math.floor(raw / tick) * tick;
  let stop: number;
  if (args.stop_loss != null) {
    stop = b3Num(args.stop_loss) ?? NaN;
    if (!(stop > 0) || (side === 'BUY' ? stop >= price : stop <= price)) {
      return { allowed: false as const, reason: 'Stop inválido (precisa estar no lado oposto à entrada).' };
    }
    if (Math.abs(price - stop) > maxStopDist + 1e-6) {
      return { allowed: false as const, reason: `Stop acima do teto de 0,5% do preço (${fitTick(side === 'BUY' ? price - maxStopDist : price + maxStopDist)}).` };
    }
    if (Math.abs(price - stop) * pv > riskBudget + 1e-6) {
      return { allowed: false as const, reason: `Stop excede o risco de 0,5% do capital (R$ ${riskBudget.toFixed(2)} para 1 contrato); reduza o stop ou aumente o capital.` };
    }
  } else {
    const rawDist = args.stop_points != null ? b3Num(args.stop_points) : Math.min(maxStopDist, maxBudgetDist);
    const dist = rawDist != null && rawDist > 0 ? Math.min(rawDist, maxStopDist, maxBudgetDist) : Math.min(maxStopDist, maxBudgetDist);
    stop = fitTick(side === 'BUY' ? price - dist : price + dist);
    if (!(Math.abs(price - stop) > 0)) stop = b3RoundToTick(asset, side === 'BUY' ? price - tick : price + tick);
    if (Math.abs(price - stop) * pv > riskBudget + 1e-6) {
      stop = fitTick(side === 'BUY' ? price - maxBudgetDist : price + maxBudgetDist);
    }
  }
  const riskDist = Math.abs(price - stop);
  const rr = Math.min(Math.max(b3Num(args.rr) ?? 2, 1.5), 4);
  let target: number;
  if (args.take_profit != null) {
    target = b3Num(args.take_profit) ?? NaN;
    if (!(target > 0) || (side === 'BUY' ? target <= price : target >= price)) return { allowed: false as const, reason: 'Alvo inválido (precisa estar no lado oposto ao stop).' };
  } else {
    target = b3RoundToTick(asset, side === 'BUY' ? price + riskDist * rr : price - riskDist * rr);
  }
  const actualRr = Math.abs(target - price) / (riskDist || 1);
  if (actualRr < 1.5) return { allowed: false as const, reason: 'Relação risco:retorno abaixo de 1:1,5 — ajuste o alvo.' };

  const riskPerContract = riskDist * pv;
  if (!(riskPerContract > 0)) return { allowed: false as const, reason: 'Risco por contrato inválido.' };
  const requestedContracts = Math.min(Math.max(Math.floor(b3Num(args.contracts) ?? 1), 1), 20);
  const contracts = Math.min(requestedContracts, Math.max(1, Math.floor(riskBudget / riskPerContract)));
  if (riskPerContract * contracts > riskBudget + 1e-6) {
    return { allowed: false as const, reason: `Mesmo 1 contrato tem risco R$ ${(riskPerContract).toFixed(2)}, acima do limite de 0,5% do capital (R$ ${riskBudget.toFixed(2)}). Reduza o stop ou aumente o capital.` };
  }

  const rows = Array.isArray(history) ? history : [];
  const today = b3BrtParts(now).day;
  const closed = rows.filter((r) => !!r.closed_at && b3Num(r.result_brl) != null)
    .sort((a, b) => Date.parse(a.closed_at) - Date.parse(b.closed_at));
  const dailyPnl = closed.filter((r) => b3BrtParts(new Date(r.closed_at)).day === today)
    .reduce((s, r) => s + Number(r.result_brl), 0);
  const open = rows.filter((r) => !r.closed_at);
  const tradesToday = rows.filter((r) => b3BrtParts(new Date(r.opened_at)).day === today).length;
  let consecutiveLosses = 0;
  for (let i = closed.length - 1; i >= 0 && Number(closed[i].result_brl) < 0; i--) consecutiveLosses++;
  const lastCloseMs = closed.length ? Date.parse(closed[closed.length - 1].closed_at) : NaN;
  const killActive = consecutiveLosses >= 3 && Number.isFinite(lastCloseMs) && now.getTime() < lastCloseMs + 3 * 3_600_000;
  const assetClosed = closed.filter((r) => String(r.asset) === asset);
  let trailingStops = 0;
  for (let i = assetClosed.length - 1; i >= 0 && assetClosed[i].outcome === 'stop'; i--) trailingStops++;
  const wins = assetClosed.filter((r) => Number(r.result_brl) > 0).length;
  const blacklisted = assetClosed.some((r) => b3BrtParts(new Date(r.closed_at)).day === today) &&
    (trailingStops >= 3 || (assetClosed.length >= 5 && wins / assetClosed.length < 0.35));

  const lastAssetStop = [...assetClosed].reverse().find((r) => r.outcome === 'stop');
  const lastStopMs = lastAssetStop?.closed_at ? Date.parse(lastAssetStop.closed_at) : NaN;
  const cooldownMs = B3_STOP_COOLDOWN_MIN * 60_000;
  const cooldownUntilMs = Number.isFinite(lastStopMs) && now.getTime() >= lastStopMs && now.getTime() < lastStopMs + cooldownMs
    ? lastStopMs + cooldownMs : NaN;
  const cooldownUntil = Number.isFinite(cooldownUntilMs) ? new Date(cooldownUntilMs).toISOString() : null;

  const limits = {
    dailyPnlBrl: Math.round(dailyPnl * 100) / 100, tradesToday,
    openPositions: open.length, openForAsset: open.filter((r) => String(r.asset) === asset).length,
    consecutiveLosses, blacklisted, cooldownUntil,
  };
  if (dailyPnl <= -(capital * B3_DAILY_LOSS_PCT / 100)) return { allowed: false as const, reason: `Limite de perda diária de ${B3_DAILY_LOSS_PCT}% atingido (R$ ${dailyPnl.toFixed(2)}).`, limits };
  if (killActive) return { allowed: false as const, reason: 'Kill switch: 3 perdas seguidas; pausa de 3h.', limits };
  if (blacklisted) return { allowed: false as const, reason: 'Ativo em blacklist (3 stops seguidos ou win rate < 35%).', limits };
  if (cooldownUntil) return { allowed: false as const, reason: `Cooldown pós-stop: aguarde ${B3_STOP_COOLDOWN_MIN} min após o último stop em ${asset}.`, limits };
  if (limits.openForAsset > 0) return { allowed: false as const, reason: 'Já existe uma simulação paper aberta deste ativo.', limits };
  if (limits.openPositions >= 5) return { allowed: false as const, reason: 'Limite de 5 posições paper abertas atingido.', limits };
  if (limits.tradesToday >= 20) return { allowed: false as const, reason: 'Limite de 20 trades paper hoje atingido.', limits };

  return {
    allowed: true as const,
    preview: {
      symbol, asset, side, entryPrice: price, stopLoss: stop, takeProfit: target,
      contracts, confidence: Number(confidence), rr: Math.round(actualRr * 100) / 100,
      riskBrl: Math.round(riskPerContract * contracts * 100) / 100,
      rewardBrl: Math.round((Math.abs(target - price) * pv * contracts) * 100) / 100,
      stopPct: Math.round((riskDist / price) * 10000) / 100,
      quoteTime: quote.quote_time ?? quote.updated_at,
    },
    limits,
  };
}

export type B3PaperReportOpts = { asset?: unknown; outcome?: unknown; from?: unknown; to?: unknown; capital?: unknown };

/**
 * Relatório do paper a partir das linhas de b3_paper_trades: curva de capital,
 * PnL por ativo/estratégia/horário, resumo diário, expectância, profit factor,
 * drawdown e % de dias positivos. Somente leitura; nunca envia ordem.
 */
export function b3PaperReportRows(rows: any[], opts: B3PaperReportOpts = {}) {
  const all = Array.isArray(rows) ? rows : [];
  const assetFilter = String(opts.asset ?? 'all').toUpperCase();
  const outcomeFilter = String(opts.outcome ?? 'all').toLowerCase();
  const dayRe = /^\d{4}-\d{2}-\d{2}$/;
  const fromDay = typeof opts.from === 'string' && dayRe.test(opts.from) ? opts.from : '';
  const toDay = typeof opts.to === 'string' && dayRe.test(opts.to) ? opts.to : '';
  const closedAll = all
    .filter((r) => !!r?.closed_at && b3Num(r?.result_brl) != null && Number.isFinite(Date.parse(r.closed_at)))
    .sort((a, b) => Date.parse(a.closed_at) - Date.parse(b.closed_at));
  const closed = closedAll.filter((r) => {
    if (assetFilter !== 'ALL' && String(r.asset ?? '').toUpperCase() !== assetFilter) return false;
    if (outcomeFilter !== 'all' && String(r.outcome ?? 'manual').toLowerCase() !== outcomeFilter) return false;
    const day = b3BrtParts(new Date(r.closed_at)).day;
    if (fromDay && day < fromDay) return false;
    if (toDay && day > toDay) return false;
    return true;
  });
  const values = closed.map((r) => Number(r.result_brl));
  const wins = values.filter((v) => v > 0);
  const losses = values.filter((v) => v < 0);
  const net = b3Round2(values.reduce((s, v) => s + v, 0));
  const winsSum = wins.reduce((s, v) => s + v, 0);
  const lossSum = Math.abs(losses.reduce((s, v) => s + v, 0));
  let run = 0, peak = 0, maxDd = 0;
  const curva = closed.map((r) => {
    run += Number(r.result_brl);
    peak = Math.max(peak, run);
    maxDd = Math.min(maxDd, run - peak);
    return { em: r.closed_at, acumuladoBrl: b3Round2(run) };
  });
  const group = (keyOf: (r: any) => string, labelOf: (key: string) => string) => {
    const map = new Map<string, number[]>();
    for (const r of closed) {
      const key = keyOf(r);
      const list = map.get(key) ?? [];
      list.push(Number(r.result_brl));
      map.set(key, list);
    }
    return [...map.entries()].map(([key, list]) => ({
      chave: key, rotulo: labelOf(key), trades: list.length,
      liquidoBrl: b3Round2(list.reduce((s, v) => s + v, 0)),
      taxaAcertoPct: list.length ? b3Round1((list.filter((v) => v > 0).length / list.length) * 100) : null,
    })).sort((a, b) => a.chave.localeCompare(b.chave));
  };
  const porAtivo = group((r) => String(r.asset ?? '?').toUpperCase(), (k) => k);
  const porEstrategia = group(
    (r) => String(r.strategy ?? 'manual').trim() || 'manual',
    (k) => (k === 'manual' ? 'Manual (sem estratégia)' : k),
  );
  const porHorario = group(
    (r) => {
      const ms = Date.parse(r.opened_at);
      return Number.isFinite(ms) ? String(Math.floor(b3BrtParts(new Date(ms)).minute / 60)).padStart(2, '0') : '--';
    },
    (k) => (k === '--' ? 'Horário inválido' : `${k}h BRT`),
  );
  const porDia = group(
    (r) => b3BrtParts(new Date(r.closed_at)).day,
    (k) => k,
  ).sort((a, b) => b.chave.localeCompare(a.chave));
  const dayMap = new Map<string, number>();
  for (const r of closed) {
    const d = b3BrtParts(new Date(r.closed_at)).day;
    dayMap.set(d, (dayMap.get(d) ?? 0) + Number(r.result_brl));
  }
  const dayValues = [...dayMap.values()];
  const capital = Math.min(Math.max(b3Num(opts.capital) ?? 10000, 1000), 10_000_000);
  const withCosts = closed.filter((r) => b3Num(r.gross_brl) != null || b3Num(r.fees_brl) != null || b3Num(r.ir_brl) != null);
  const brutoBrl = b3Round2(withCosts.reduce((s, r) => s + (b3Num(r.gross_brl) ?? Number(r.result_brl)), 0));
  const emolumentosBrl = b3Round2(withCosts.reduce((s, r) => s + (b3Num(r.fees_brl) ?? 0), 0));
  const irBrl = b3Round2(withCosts.reduce((s, r) => s + (b3Num(r.ir_brl) ?? 0), 0));
  return {
    resumo: {
      total: all.length,
      abertas: all.filter((r) => !r?.closed_at).length,
      encerradas: closed.length,
      acertos: wins.length,
      perdas: losses.length,
      taxaAcertoPct: closed.length ? b3Round1((wins.length / closed.length) * 100) : null,
      liquidoBrl: net,
      tradesComCustos: withCosts.length,
      brutoBrl,
      emolumentosBrl,
      irBrl,
      resultadoPctCapital: b3Round2((net / capital) * 100),
      expectativaBrl: closed.length ? b3Round2(net / closed.length) : null,
      profitFactor: lossSum > 0 ? b3Round2(winsSum / lossSum) : null,
      drawdownMaxBrl: b3Round2(Math.abs(maxDd)),
      piorTradeBrl: values.length ? b3Round2(Math.min(...values)) : 0,
      diasPositivosPct: dayValues.length ? b3Round1((dayValues.filter((v) => v > 0).length / dayValues.length) * 100) : null,
    },
    curva,
    porAtivo,
    porEstrategia,
    porHorario,
    porDia,
    operacoes: closed.slice(-30).map((r) => ({
      id: r.id, ativo: r.asset, contrato: r.symbol, lado: r.side, contratos: r.contracts,
      estrategia: String(r.strategy ?? 'manual').trim() || 'manual',
      entrada: r.entry_price, saida: r.exit_price, resultado: r.outcome ?? 'manual',
      liquidoBrl: b3Round2(Number(r.result_brl)),
      ...(b3Num(r.gross_brl) != null ? { brutoBrl: b3Round2(Number(r.gross_brl)) } : {}),
      ...(b3Num(r.fees_brl) != null ? { emolumentosBrl: b3Round2(Number(r.fees_brl)) } : {}),
      ...(b3Num(r.ir_brl) != null ? { irBrl: b3Round2(Number(r.ir_brl)) } : {}),
      abertaEm: r.opened_at, fechadaEm: r.closed_at,
    })),
    filtro: { ativo: assetFilter, resultado: outcomeFilter, de: fromDay || null, ate: toDay || null },
  };
}

const b3ActiveSymbols = (): string[] => {
  const active = B3_CONTRACTS.filter((c) => isB3Symbol(c.symbol)).map((c) => c.symbol);
  return active.length ? active : ['WING27', 'WDOF27'];
};

function summarizeB3Candles(rows: any[]) {
  if (!rows?.length) return null;
  const ordered = [...rows].sort((x, y) => String(x.bucket_start).localeCompare(String(y.bucket_start)));
  const highs = ordered.map((c) => Number(c.high)).filter(Number.isFinite);
  const lows = ordered.map((c) => Number(c.low)).filter(Number.isFinite);
  const last = ordered[ordered.length - 1];
  return {
    quantidade: ordered.length,
    de: ordered[0].bucket_start,
    ate: last.bucket_start,
    maxima: highs.length ? Math.max(...highs) : null,
    minima: lows.length ? Math.min(...lows) : null,
    ultimoFechamento: Number(last.close),
    ultimos: ordered.slice(-5).map((c) => ({
      t: c.bucket_start, a: Number(c.open), m: Number(c.high), n: Number(c.low), f: Number(c.close), negocios: c.trades ?? null,
    })),
  };
}

async function readB3Quotes(db: any, symbols: string[]) {
  const { data, error } = await db.from('b3_quotes')
    .select('symbol,price,variation_pct,open,high,low,prev_close,trades,quote_time,updated_at,source')
    .in('symbol', symbols);
  if (error) return null;
  return data ?? [];
}

async function runB3Market(db: any, a: any) {
  const requested = a.symbol && isB3LikeSymbol(a.symbol) ? [String(a.symbol)] : b3ActiveSymbols();
  const limit = Math.min(Math.max(Number(a.limit) || 30, 5), 120);
  const quotes = await readB3Quotes(db, requested);
  if (!quotes) return { out: 'Não consegui ler as cotações B3 agora (tente de novo).' };
  const { data: candles, error: cErr } = await db.from('b3_candles_1m')
    .select('symbol,bucket_start,open,high,low,close,trades')
    .in('symbol', requested)
    .order('bucket_start', { ascending: false })
    .limit(limit * Math.max(1, requested.length) * 3);
  if (cErr) return { out: 'Não consegui ler os candles B3 agora (tente de novo).' };
  const now = Date.now();
  const bySymbol: Record<string, any[]> = {};
  for (const row of candles ?? []) {
    const s = String(row.symbol);
    if (!bySymbol[s]) bySymbol[s] = [];
    if (bySymbol[s].length < limit) bySymbol[s].push(row);
  }
  const latestUpdated = quotes
    .map((q: any) => String(q.updated_at ?? ''))
    .filter((v: string) => Number.isFinite(Date.parse(v)))
    .sort()
    .pop() ?? null;
  const bridge = b3BridgeMonitor(latestUpdated, now);
  const payload = {
    fonte: 'Profit Pro RTD via bridge local (tabelas b3_quotes e b3_candles_1m; candles de 1 min)',
    agora: new Date(now).toISOString(),
    contratos: requested,
    bridge: {
      ...bridge,
      ultimaGravacao: latestUpdated,
      limiteAlertaSegundos: B3_BRIDGE_ALERT_SECONDS,
      mensagem: bridge.status === 'ativo'
        ? 'Bridge/Profit Pro ativo (heartbeat recente).'
        : bridge.status === 'atrasado'
          ? 'Bridge/Profit Pro atrasado (mais de 90 s sem heartbeat); confira o Profit Pro e o bridge local.'
          : 'Bridge/Profit Pro sem atualizar há mais de 2 min (ou sem heartbeat): cotações podem estar atrasadas. Verifique se o Profit Pro está aberto, logado e com RTD ativo, e reinicie o bridge se necessário.',
    },
    cotacoes: quotes.map((q: any) => ({ ...q, ...b3BridgeFreshness(q.updated_at, now) })),
    candles: Object.fromEntries(Object.entries(bySymbol).map(([s, rows]) => [s, summarizeB3Candles(rows)])),
    aviso: 'Cotação/candles do Profit Pro; o preço dos sinais é o do alerta, não a cotação. Nada aqui envia ordem.',
  };
  return { out: cut(payload) };
}

async function readB3Ticker(db: any, symbol: string) {
  const quotes = await readB3Quotes(db, [symbol]);
  if (!quotes) return { erro: 'Não consegui ler a cotação B3 agora.' };
  if (!quotes.length) return { erro: `Sem cotação RTD para ${symbol}; o bridge local pode estar parado ou o pregão ainda não começou.` };
  return { ...quotes[0], ...b3BridgeFreshness(quotes[0].updated_at), fonte: 'Profit Pro RTD (b3_quotes)' };
}

async function runB3Signals(db: any, a: any) {
  const limit = Math.min(Math.max(Number(a.limit) || 10, 1), 30);
  const { data, error } = await db.from('b3_signals')
    .select('id,symbol,side,price,stop_loss,take_profit,confidence,executed,created_at,source')
    .order('created_at', { ascending: false }).limit(limit);
  if (error) return { out: 'Não consegui ler os sinais B3 agora (tente de novo).' };
  return { out: cut({ total: data?.length ?? 0, sinais: data ?? [], aviso: 'Sinais do TradingView; preço é o do alerta, não cotação ao vivo.' }) };
}

async function runB3PaperTrades(db: any, userId: string, a: any) {
  const limit = Math.min(Math.max(Number(a.limit) || 15, 1), 50);
  const { data, error } = await db.from('b3_paper_trades')
    .select('*')
    .eq('user_id', userId).order('opened_at', { ascending: false }).limit(limit);
  if (error) return { out: 'Não consegui ler as simulações B3 agora (tente de novo).' };
  const rows = (data ?? []) as any[];
  const abertas = rows.filter((r) => !r.closed_at).length;
  const encerradas = rows.filter((r) => !!r.closed_at);
  const resultadoTotal = encerradas.reduce((sum, r) => sum + (Number(r.result_brl) || 0), 0);
  const acertos = encerradas.filter((r) => Number(r.result_brl) > 0).length;
  return {
    out: cut({
      resumo: { total: rows.length, abertas, encerradas: encerradas.length, acertos, resultadoTotalBrl: Number(resultadoTotal.toFixed(2)) },
      trades: rows,
      aviso: 'Simulações paper (nunca ordem real); resultado líquido conforme gravado (o painel e o chat aplicam slippage de 1 tick, emolumentos B3 e IR de 20%). Para curva de capital e PnL por ativo/estratégia use get_b3_paper_report.',
    }),
  };
}

async function runB3PaperReport(db: any, userId: string, a: any) {
  if (userId === ANON_ID) return { out: 'Faça login no app para ver o relatório do paper B3.' };
  const { data, error } = await db.from('b3_paper_trades')
    .select('*').eq('user_id', userId).order('opened_at', { ascending: true }).limit(500);
  if (error) return { out: 'Não consegui ler as simulações B3 agora (tente de novo).' };
  const report = b3PaperReportRows((data ?? []) as any[], a);
  return {
    out: cut({
      fonte: 'b3_paper_trades (simulações paper do usuário; nunca ordem real)',
      ...report,
      aviso: 'Relatório paper; resultado líquido conforme gravado (painel/chat aplicam slippage de 1 tick, emolumentos B3 e IR day trade de 20%). Custos estimados; confira a tabela vigente da B3/corretora.',
    }),
  };
}

async function runB3PaperClose(db: any, userId: string, a: any, dryRun: boolean): Promise<ToolResult> {
  if (userId === ANON_ID) return { out: 'Faça login no app antes de encerrar uma simulação paper B3.' };
  const { data, error } = await db.from('b3_paper_trades')
    .select('*').eq('user_id', userId).is('closed_at', null).order('opened_at', { ascending: false }).limit(50);
  if (error) return { out: 'Não consegui ler suas simulações paper agora (tente de novo).' };
  const rows = (data ?? []) as any[];
  const id = a.id != null ? String(a.id) : '';
  const symbol = String(a.symbol ?? '').trim().toUpperCase();
  const target = id
    ? rows.find((r) => String(r.id) === id)
    : symbol
      ? rows.find((r) => String(r.symbol).toUpperCase() === symbol)
      : rows[0];
  if (!target) {
    return { out: 'Nenhuma simulação paper aberta encontrada para encerrar. Nada foi alterado e nenhuma ordem foi enviada.' };
  }
  let exitPrice = b3Num(a.exit_price);
  if (exitPrice == null) {
    const quotes = await readB3Quotes(db, [String(target.symbol)]);
    const q = quotes?.[0];
    const fresh = b3BridgeFreshness(q?.updated_at, Date.now());
    if (!q || !fresh.bridgeActive) {
      return { out: 'Informe exit_price: a cotação RTD do Profit Pro está ausente ou com mais de 90 s. Nada foi alterado.' };
    }
    exitPrice = b3Num(q.price);
  }
  if (!exitPrice || exitPrice <= 0) return { out: 'Preço de saída inválido. Nada foi alterado.' };
  const asset: 'WIN' | 'WDO' = String(target.asset).toUpperCase() === 'WDO' ? 'WDO' : 'WIN';
  const pv = b3PointValue(target.symbol) ?? (asset === 'WIN' ? 0.2 : 10);
  const side: 'BUY' | 'SELL' = String(target.side).toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  const contracts = Math.max(1, Math.floor(b3Num(target.contracts) ?? 1));
  const entry = Number(target.entry_price);
  if (!(entry > 0)) return { out: 'Simulação com preço de entrada inválido. Nada foi alterado.' };
  const net = b3NetTradeResult(asset, side, entry, exitPrice, contracts, pv);
  const stop = b3Num(target.stop_loss);
  const tp = b3Num(target.take_profit);
  const hitStop = stop != null && (side === 'BUY' ? exitPrice <= stop : exitPrice >= stop);
  const hitTarget = tp != null && (side === 'BUY' ? exitPrice >= tp : exitPrice <= tp);
  const outcome = hitStop ? 'stop' : hitTarget ? 'target' : 'manual';
  const detail = {
    simulacaoPaper: true, ordemReal: false, id: target.id, symbol: target.symbol, asset, side, contracts,
    entryPrice: entry, exitPrice, exitFillPrice: net.exitFillPrice, pontos: net.pontos,
    brutoBrl: net.brutoBrl, emolumentosBrl: net.emolumentosBrl, irBrl: net.irBrl, liquidoBrl: net.liquidoBrl,
    resultado: outcome,
  };
  if (dryRun) {
    return {
      out: cut({ ...detail, aviso: 'Modo simulação: nada foi gravado e nenhuma ordem foi enviada.' }),
      action: { summary: describeAction('close_b3_paper_trade', a), ok: true, simulated: true },
    };
  }
  const closedAt = new Date().toISOString();
  const { data: updated, error: upErr } = await db.from('b3_paper_trades')
    .update({
      closed_at: closedAt, exit_price: exitPrice, result_points: net.pontos,
      result_brl: net.liquidoBrl, outcome,
      gross_brl: net.brutoBrl, fees_brl: net.emolumentosBrl, ir_brl: net.irBrl,
    })
    .eq('id', target.id).eq('user_id', userId).is('closed_at', null).select('id');
  if (upErr) return { out: 'Não consegui encerrar a simulação paper agora (tente de novo).' };
  if (!updated?.length) return { out: 'Simulação já encerrada ou não encontrada. Nada foi alterado.' };
  return {
    out: cut({
      ...detail, encerrada: true, fechadaEm: closedAt,
      aviso: 'Simulação paper encerrada na sua conta. Nenhuma ordem real foi enviada.',
    }),
    action: { summary: describeAction('close_b3_paper_trade', a), ok: true },
  };
}

async function runB3Compare(db: any, a: any) {
  const requested = a.symbol && isB3LikeSymbol(a.symbol)
    ? [b3ActiveContract(String(a.symbol).toUpperCase().startsWith('WDO') ? 'WDO' : 'WIN', new Date()) ?? String(a.symbol).toUpperCase()]
    : b3ActiveSymbols();
  const limit = Math.min(Math.max(b3Num(a.limit) ?? 240, 60), 500);
  const { data: candles, error } = await db.from('b3_candles_1m')
    .select('symbol,bucket_start,open,high,low,close,trades')
    .in('symbol', requested)
    .order('bucket_start', { ascending: false })
    .limit(limit * Math.max(1, requested.length) * 3);
  if (error) return { out: 'Não consegui ler os candles B3 agora (tente de novo).' };
  const strategies = ['pullback', 'breakout', 'cruzamento', 'reversao'] as const;
  const comparacao = requested.map((s) => {
    const rows = (candles ?? []).filter((c: any) => String(c.symbol) === s);
    const results = strategies.map((strategy) => b3BacktestEntries(rows, s, { ...a, strategy }));
    const ranking = [...results]
      .sort((x, y) => y.liquidoBrl - x.liquidoBrl)
      .map((r) => ({
        estrategia: r.estrategia, entradas: r.entradas, taxaAcerto: r.taxaAcerto,
        liquidoBrl: r.liquidoBrl, expectativaBrl: r.expectativaBrl, profitFactor: r.profitFactor,
        drawdownMaxBrl: r.drawdownMaxBrl, diasPositivosPct: r.diasPositivosPct,
        piorPerdaBrl: r.piorPerdaBrl, walkForward: r.walkForward, porHorario: r.porHorario,
      }));
    return { simbolo: s, velas: results[0]?.velas ?? 0, melhor: ranking[0]?.estrategia ?? null, ranking };
  });
  return {
    out: cut({
      fonte: 'candles reais de 1 min do Profit Pro RTD (b3_candles_1m)',
      comparacao,
      aviso: 'Comparação paper (sem ordens nem gravações) com slippage de 1 tick por lado, emolumentos B3 e IR day trade de 20%. Amostra curta não garante resultado futuro.',
    }),
  };
}

async function runB3Simulation(db: any, a: any) {
  const requested = a.symbol && isB3LikeSymbol(a.symbol)
    ? [b3ActiveContract(String(a.symbol).toUpperCase().startsWith('WDO') ? 'WDO' : 'WIN', new Date()) ?? String(a.symbol).toUpperCase()]
    : b3ActiveSymbols();
  const limit = Math.min(Math.max(b3Num(a.limit) ?? 120, 30), 500);
  const { data: candles, error } = await db.from('b3_candles_1m')
    .select('symbol,bucket_start,open,high,low,close,trades')
    .in('symbol', requested)
    .order('bucket_start', { ascending: false })
    .limit(limit * Math.max(1, requested.length) * 3);
  if (error) return { out: 'Não consegui ler os candles B3 agora (tente de novo).' };
  const resultados = requested.map((s) =>
    b3BacktestEntries((candles ?? []).filter((c: any) => String(c.symbol) === s), s, a));
  return {
    out: cut({
      fonte: 'candles reais de 1 min do Profit Pro RTD (b3_candles_1m)',
      resultados,
      aviso: 'Simulação paper, sem ordens nem gravações. Resultado líquido com slippage de 1 tick por lado, emolumentos B3 e IR day trade de 20%; travas de horário/calendário e cooldown pós-stop espelham o painel. Amostra curta não garante resultado futuro.',
    }),
  };
}

async function runB3PaperOpen(db: any, userId: string, a: any, dryRun: boolean): Promise<ToolResult> {
  if (userId === ANON_ID) {
    return { out: 'Faça login no app antes de registrar uma simulação paper B3.' };
  }
  const symbol = String(a.symbol ?? '').trim().toUpperCase();
  if (!isB3LikeSymbol(symbol)) {
    return { out: 'Informe o contrato B3 ativo (ex.: WING27 ou WDOF27).' };
  }
  const quotes = await readB3Quotes(db, [symbol]);
  const quote = quotes?.[0] ?? null;
  const { data: history, error: hErr } = await db.from('b3_paper_trades')
    .select('*').eq('user_id', userId).order('opened_at', { ascending: false }).limit(200);
  if (hErr) return { out: 'Não consegui ler suas simulações paper agora (tente de novo).' };
  const check = b3PaperEntryCheck({ args: a, quote, history: history ?? [] });
  if (!check.allowed) {
    return { out: `SIMULAÇÃO NÃO LIBERADA: ${check.reason}\nNenhuma ordem foi enviada e nada foi gravado.` };
  }
  const p = check.preview;
  const strategy = typeof a.strategy === 'string' ? a.strategy.trim().toLowerCase().slice(0, 40) : '';
  const detail = {
    simulacaoPaper: true, ordemReal: false, ...p,
    estrategia: strategy || 'manual',
    regraRisco: '0,5% do capital por trade · stop máximo de 0,5% do preço · perda diária máxima de 2%',
  };
  if (dryRun) {
    return {
      out: cut({ ...detail, aviso: 'Modo simulação: nenhuma ordem enviada e nada gravado.' }),
      action: { summary: describeAction('open_b3_paper_trade', a), ok: true, simulated: true },
    };
  }
  const { error: insErr } = await db.from('b3_paper_trades').insert({
    user_id: userId, signal_id: null, asset: p.asset, symbol: p.symbol, side: p.side,
    entry_price: p.entryPrice, stop_loss: p.stopLoss, take_profit: p.takeProfit,
    confidence: p.confidence, contracts: p.contracts,
    opened_at: new Date().toISOString(), signal_at: String(quote?.quote_time ?? new Date().toISOString()),
    strategy: strategy || null,
  });
  if (insErr) return { out: 'Não consegui registrar a simulação paper agora (tente de novo).' };
  return {
    out: cut({ ...detail, registrado: true, aviso: 'Simulação paper registrada na sua conta. Nenhuma ordem real foi enviada.' }),
    action: { summary: describeAction('open_b3_paper_trade', a), ok: true },
  };
}

const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[]) =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const str = { type: 'string' }; const num = { type: 'number' }; const side = { type: 'string', enum: ['Buy', 'Sell'] };
const TOOLS = [
  fn('get_positions', 'Posições abertas na Bybit', {}, []),
  fn('get_balance', 'Saldo da conta Bybit', {}, []),
  fn('get_ticker', 'Preço atual de um símbolo', { symbol: str }, ['symbol']),
  fn('get_closed_pnl', 'Últimos trades fechados com P&L', { limit: num }, []),
  fn('get_strategy_config', 'Configuração atual do robô e aprendizado do ML', {}, []),
  fn('scan_market', 'Lista os ativos perpétuos USDT da Bybit mais negociados, com variação 24h', { top: num }, []),
  fn('get_indicators', 'Calcula indicadores determinísticos (ATR, RSI, ADX, VWAP, EMA, Bollinger, RVOL) e o gate de risco de um ativo', { symbol: str, interval: str, limit: num }, ['symbol']),
  fn('agent_status', 'Lê a memória persistente do agente (kill switch, blacklist, trades e desempenho recente)', { symbol: str }, []),
  fn('agent_record_result', 'Registra o resultado de um trade fechado na memória do agente e atualiza kill switch/blacklist', { symbol: str, result: { type: 'string', enum: ['win', 'loss', 'stop'] }, pnlPct: num }, ['symbol', 'result', 'pnlPct']),
  fn('daily_review', 'Executa a rotina diária das 00:00 UTC: P&L, win rate, profit factor, drawdown e melhores ativos', {}, []),
  fn('check_api', 'Verifica a chave da API Bybit: validade, permissões, vencimento', {}, []),
  fn('execute_order', 'ABRE ordem real, mas somente após confirmação explícita do usuário', { symbol: str, side, qty: num, orderType: { type: 'string', enum: ['Market', 'Limit'] }, price: num, stopLoss: num, takeProfit: num, leverage: num, reason: str }, ['symbol', 'side', 'qty', 'stopLoss', 'reason']),
  fn('execute_close', 'FECHA posição real, mas somente após confirmação explícita do usuário', { symbol: str, side: { ...side, description: 'lado da posição aberta' }, qty: num, reason: str }, ['symbol', 'side', 'qty', 'reason']),
  fn('execute_set_stop', 'AJUSTA SL/TP de posição real, mas somente após confirmação explícita do usuário', { symbol: str, stopLoss: num, takeProfit: num, reason: str }, ['symbol', 'reason']),
  fn('get_b3_market', 'Lê cotações RTD do Profit Pro e candles de 1 min de WIN/WDO (B3); somente leitura, sem ordens', { symbol: str, limit: num }, []),
  fn('get_b3_signals', 'Lista os últimos sinais B3 (WIN/WDO) recebidos do TradingView; somente leitura', { limit: num }, []),
  fn('get_b3_paper_trades', 'Lista as simulações paper B3 do usuário e o resultado acumulado; somente leitura', { limit: num }, []),
  fn('simulate_b3_entries', 'Backtest paper de entradas em WIN/WDO sobre candles reais de 1 min do Profit Pro: taxa de acerto, erros/lacunas dos dados, pior perda, drawdown e kill switch; somente leitura, sem ordens nem gravações', { symbol: str, strategy: { type: 'string', enum: ['pullback', 'breakout', 'cruzamento', 'reversao'] }, stopPoints: num, rr: num, capital: num, limit: num }, []),
  fn('open_b3_paper_trade', 'Abre uma simulação paper B3 (WIN/WDO) no b3_paper_trades do usuário, após confirmação explícita, com stop/alvo/risco validados; NUNCA envia ordem real', { symbol: str, side: { type: 'string', enum: ['BUY', 'SELL'] }, entry_price: num, stop_loss: num, take_profit: num, stop_points: num, rr: num, contracts: num, confidence: num, capital: num, strategy: { type: 'string', enum: ['pullback', 'breakout', 'cruzamento', 'reversao', 'manual'] } }, ['symbol', 'side']),
  fn('get_b3_news', 'Lista notícias recentes de mercado/B3 de fontes públicas (RSS: InfoMoney, Bora Investir/B3, Money Times, UOL, Folha, G1); somente leitura', { limit: num }, []),
  fn('get_b3_paper_report', 'Relatório do paper B3 do usuário: curva de capital, PnL por ativo/estratégia/horário, resumo diário, expectância, profit factor, drawdown e % de dias positivos; filtros opcionais por ativo, resultado e período (YYYY-MM-DD); somente leitura', { asset: { type: 'string', enum: ['WIN', 'WDO', 'all'] }, outcome: { type: 'string', enum: ['target', 'stop', 'manual', 'all'] }, from: str, to: str, capital: num }, []),
  fn('close_b3_paper_trade', 'Encerra uma simulação paper B3 aberta do usuário (por id ou símbolo; sem filtro usa a mais recente) com exit_price ou cotação RTD, aplicando slippage de 1 tick, emolumentos B3 e IR 20%; exige confirmação explícita; NUNCA envia ordem real', { id: str, symbol: str, exit_price: num }, []),
  fn('compare_b3_strategies', 'Compara as 4 estratégias de backtest paper (pullback, breakout, cruzamento, reversao) nos candles reais de 1 min do Profit Pro, com custos/slippage/IR, expectância, profit factor, drawdown, % dias positivos, desempenho por horário e walk-forward; somente leitura, sem ordens nem gravações', { symbol: str, stopPoints: num, rr: num, capital: num, limit: num }, []),
  // New research tools
  fn('web_search', 'Pesquisa na web (notícias, artigos) baseada em uma query.', { query: str }, ['query']),
  fn('fetch_page', 'Recupera o texto puro de uma página web.', { url: str }, ['url']),
  fn('github_repo', 'Lê informações de um repositório público do GitHub, opcionalmente um arquivo.', { owner: str, repo: str, path: str }, ['owner', 'repo']),
  fn('youtube_transcript', 'Obtém a transcrição de um vídeo do YouTube.', { url: str }, ['url']),
];
const cut = (v: unknown) => JSON.stringify(v).slice(0, 6000);
const safe = async (p: Promise<any>) => { try { return { ok: true, data: await p }; } catch (e) { return { ok: false, error: (e as Error).message }; } };

// ---- Research capabilities (read-only) -------------------------------------
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const decodeEntities = (s: string) => s
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ')
  .replace(/&#39;/g, "'").replace(/&#x27;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));

// Read-only URL fetching must never reach private/metadata networks.
function isPublicHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return false;
    if (h.includes(':')) return false; // IPv6 literal (loopback/link-local ambiguity)
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(h)) {
      const [a, b] = h.split('.').map(Number);
      if (a === 0 || a === 10 || a === 127 || a >= 224
        || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 168)) return false;
    }
    return true;
  } catch { return false; }
}

async function fetchPage(url: string): Promise<string> {
  if (!isPublicHttpUrl(url)) return 'URL inválida ou não pública.';
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000), redirect: 'follow' });
    if (!res.ok) return `Não consegui abrir a fonte (HTTP ${res.status}).`;
    const html = await res.text();
    return decodeEntities(html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ').trim()).slice(0, 12000) || 'Página sem conteúdo textual legível.';
  } catch (e) { return `Não consegui abrir a fonte: ${(e as Error).message}`; }
}

// ---- Notícias de mercado/B3 (RSS público, somente leitura) ------------------
// O servidor busca feeds abertos de economia e devolve apenas manchetes
// normalizadas (nunca corpo de erro ou URL de upstream). Não envia ordem e não
// passa por IA: o chat só lê e resume com fonte e horário.
export type B3NewsItem = {
  title: string;
  url: string;
  source: string;
  publishedAt: string | null;
  summary: string;
};
export const B3_NEWS_FEEDS: { source: string; url: string }[] = [
  { source: 'InfoMoney', url: 'https://www.infomoney.com.br/feed/' },
  { source: 'Bora Investir (B3)', url: 'https://borainvestir.b3.com.br/feed/' },
  { source: 'Money Times', url: 'https://www.moneytimes.com.br/feed/' },
  { source: 'UOL Economia', url: 'https://rss.uol.com.br/feed/economia.xml' },
  { source: 'Folha Mercado', url: 'https://feeds.folha.uol.com.br/mercado/rss091.xml' },
  { source: 'G1 Economia', url: 'https://g1.globo.com/rss/g1/economia/' },
];
const B3_NEWS_RELEVANCE = /(ibovespa|bolsa|cambio|dolar|juros|selic|copom|ipca|inflacao|pce|fed|reforma tributaria|fiscal|petroleo|brent|vale|minerio|petrobras|china|wall street|nasdaq|dow jones|s&p|mini.?indice|mini.?dolar|\bwin\b|\bwdo\b|dolar futuro|indice futuro|mercado|bolsas|acoes|divida|orcamento|comercio|atividade|\bpib\b|confianca|emprego|desemprego|tesouro|exportacao|importacao)/;

const normalizeForMatch = (s: string) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

const stripNewsText = (raw: string) => decodeEntities(String(raw ?? '')
  .replace(/<!\[CDATA\[/g, '').replace(/\]\]>/g, '')
  .replace(/<[^>]+>/g, ' '))
  .replace(/<[^>]+>/g, ' ')
  .replace(/\s+/g, ' ').trim();

const cleanNewsUrl = (raw: string): string => {
  const url = stripNewsText(raw);
  // Alguns feeds (ex.: Folha) embrulham o link num redirecionador "*https://...".
  const star = url.search(/\*https?:\/\//i);
  return star >= 0 ? url.slice(star + 1) : url;
};

function isB3MarketNews(item: B3NewsItem): boolean {
  // Relevância pelo título evita que o rótulo de seção ("Mercado") do feed
  // faça qualquer matéria de economia geral passar como notícia de B3/câmbio.
  return B3_NEWS_RELEVANCE.test(normalizeForMatch(item.title));
}

export function parseRssItems(xml: string, source: string, maxItems = 40): B3NewsItem[] {
  if (!xml) return [];
  const blocks = [...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].map((m) => m[1]);
  const entries = blocks.length
    ? blocks
    : [...xml.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi)].map((m) => m[1]);
  const out: B3NewsItem[] = [];
  for (const block of entries.slice(0, maxItems)) {
    const title = stripNewsText(block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '');
    if (!title) continue;
    const rawLink = block.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1]
      ?? block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1]
      ?? block.match(/<guid[^>]*>([\s\S]*?)<\/guid>/i)?.[1]
      ?? '';
    const url = cleanNewsUrl(rawLink);
    if (!isPublicHttpUrl(url)) continue;
    const rawDate = stripNewsText(
      block.match(/<(?:pubDate|published|updated|dc:date)>([\s\S]*?)<\/(?:pubDate|published|updated|dc:date)>/i)?.[1] ?? '',
    );
    const ts = Date.parse(rawDate);
    const summary = stripNewsText(
      block.match(/<(?:description|summary|content:encoded)>([\s\S]*?)<\/(?:description|summary|content:encoded)>/i)?.[1] ?? '',
    ).slice(0, 220);
    out.push({
      title: title.slice(0, 180),
      url,
      source,
      publishedAt: Number.isFinite(ts) ? new Date(ts).toISOString() : null,
      summary,
    });
  }
  return out;
}

export function selectB3News(items: B3NewsItem[], limit = 12, maxPerSource = 3): B3NewsItem[] {
  const seenTitles = new Set<string>();
  const seenUrls = new Set<string>();
  const unique: B3NewsItem[] = [];
  for (const item of items) {
    const key = normalizeForMatch(item.title).replace(/[^a-z0-9]+/g, ' ').trim();
    if (!key || seenTitles.has(key) || seenUrls.has(item.url)) continue;
    seenTitles.add(key);
    seenUrls.add(item.url);
    unique.push(item);
  }
  unique.sort((x, y) => (Date.parse(y.publishedAt ?? '') || 0) - (Date.parse(x.publishedAt ?? '') || 0));
  const perSource: Record<string, number> = {};
  const picked: B3NewsItem[] = [];
  for (const item of unique) {
    if (picked.length >= limit) break;
    if (!isB3MarketNews(item)) continue;
    if ((perSource[item.source] ?? 0) >= maxPerSource) continue;
    perSource[item.source] = (perSource[item.source] ?? 0) + 1;
    picked.push(item);
  }
  return picked;
}

async function readFeedText(res: Response): Promise<string> {
  const bytes = new Uint8Array(await res.arrayBuffer());
  // Alguns feeds (ex.: Folha) declaram ISO-8859-1 no XML; decodificar como
  // UTF-8 transformaria acentos em caracteres de substituição.
  const head = new TextDecoder('ascii').decode(bytes.subarray(0, 300));
  const declared = /encoding=["']([\w-]+)["']/i.exec(head)?.[1]
    ?? /charset=([\w-]+)/i.exec(res.headers.get('content-type') ?? '')?.[1];
  const encoding = (declared ?? '').toLowerCase();
  if (encoding && !/^utf-?8$/.test(encoding)) {
    try {
      return new TextDecoder(encoding).decode(bytes);
    } catch {
      // Codificação não suportada: segue com UTF-8.
    }
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export async function fetchB3News(
  opts: { limit?: number; timeoutMs?: number; fetcher?: typeof fetch } = {},
): Promise<{ items: B3NewsItem[]; sources: string[]; fetchedAt: string }> {
  const limit = Math.min(Math.max(Number(opts.limit) || 12, 1), 24);
  const fetcher = opts.fetcher ?? fetch;
  const fetched = await Promise.allSettled(B3_NEWS_FEEDS.map(async (feed) => {
    const res = await fetcher(feed.url, {
      headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.1' },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 7000),
      redirect: 'follow',
    });
    if (!res.ok) {
      console.warn(`[b3-news] ${feed.source}: HTTP ${res.status}`);
      return { source: feed.source, items: [] as B3NewsItem[], ok: false };
    }
    return { source: feed.source, items: parseRssItems(await readFeedText(res), feed.source), ok: true };
  }));
  const items: B3NewsItem[] = [];
  const sources: string[] = [];
  for (const result of fetched) {
    if (result.status === 'fulfilled') {
      if (result.value.ok) sources.push(result.value.source);
      items.push(...result.value.items);
    } else {
      console.warn('[b3-news] feed indisponível:', (result.reason as Error)?.name ?? 'erro');
    }
  }
  return { items: selectB3News(items, limit), sources, fetchedAt: new Date().toISOString() };
}

async function githubRepo(owner: string, repo: string, path?: string): Promise<string> {
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) return 'owner/repo inválidos.';
  const token = Deno.env.get('GITHUB_TOKEN');
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'trading-chat-research',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const gh = async (p: string) => {
    const res = await fetch(`https://api.github.com${p}`, { headers, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
    return res.json();
  };
  try {
    const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const meta = await gh(base);
    const out: Record<string, unknown> = {
      nome: meta.full_name, descricao: meta.description, stars: meta.stargazers_count,
      licenca: meta.license?.spdx_id ?? 'desconhecida', ultimo_commit: meta.pushed_at,
      linguagem: meta.language,
      aviso_licenca: ['GPL-2.0', 'GPL-3.0', 'AGPL-3.0'].includes(meta.license?.spdx_id)
        ? 'ATENÇÃO: licença copyleft — uso comercial pode exigir abrir o código derivado.' : undefined,
    };
    try { out.arquivos = ((await gh(`${base}/git/trees/HEAD?recursive=1`)).tree ?? [])
      .filter((t: { type: string }) => t.type === 'blob').map((t: { path: string }) => t.path).slice(0, 300); }
    catch { out.arquivos = 'indisponível'; }
    if (path) {
      const file = await gh(`${base}/contents/${path.replace(/^\/+/, '')}`);
      if ((file.size ?? 0) > 200 * 1024) out.arquivo_lido = `Arquivo excede 200 KB (${file.size} bytes).`;
      else if (file.content) out.arquivo_lido = { path, conteudo: atob(file.content.replace(/\n/g, '')).slice(0, 20000) };
      else out.arquivo_lido = 'Sem conteúdo de texto (binário?).';
    }
    return JSON.stringify(out).slice(0, 16000);
  } catch (e) { return `Não consegui ler o repositório: ${(e as Error).message}`; }
}

async function youtubeTranscript(url: string): Promise<string> {
  const m = url.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([\w-]{11})/);
  if (!m) return 'URL de vídeo do YouTube inválida.';
  try {
    const html = await (await fetch(`https://www.youtube.com/watch?v=${m[1]}`, {
      headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000),
    })).text();
    const cap = html.match(/"captionTracks":(\[.*?\])/);
    if (!cap) return 'Vídeo sem transcrição disponível.';
    const tracks = JSON.parse(cap[1]);
    const track = tracks.find((t: { languageCode?: string }) => t.languageCode?.startsWith('pt')) ?? tracks[0];
    if (!isPublicHttpUrl(track.baseUrl)) return 'Transcrição indisponível (URL insegura).';
    const xml = await (await fetch(track.baseUrl, { signal: AbortSignal.timeout(15000) })).text();
    const text = [...xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map((x) => decodeEntities(x[1])).join(' ').replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, 12000) : 'Vídeo sem transcrição disponível.';
  } catch (e) { return `Não consegui obter a transcrição: ${(e as Error).message}`; }
}

export async function apiStatus(exec: Exec) {
  const r = await safe(exec('get_api_info'));
  if (!r.ok) return { ok: false, problem: r.error };
  const d = r.data || {};
  const exp = d.expiredAt ? new Date(d.expiredAt) : null;
  const days = exp ? Math.floor((exp.getTime() - Date.now()) / 86400000) : null;
  return { ok: true, readOnly: d.readOnly === 1, permissions: d.permissions, ips: d.ips, expiresAt: exp?.toISOString() ?? null, daysLeft: days, warning: days !== null && days <= 7 ? `Chave vence em ${days} dia(s)` : null };
}

const toNum = (v: unknown): number | undefined => {
  const x = Number(v);
  return Number.isFinite(x) ? x : undefined;
};

async function readAgentState(db: any, userId: string, symbol?: string): Promise<any | null> {
  try {
    let q = db.from('agent_state').select('*').eq('user_id', userId);
    if (symbol) q = q.eq('symbol', symbol);
    const { data, error } = await q.order('updated_at', { ascending: false }).limit(symbol ? 1 : 50);
    if (error) return null;
    return symbol ? (data?.[0] ?? null) : data;
  } catch { return null; }
}

async function readAgentTrades(db: any, userId: string): Promise<any[]> {
  try {
    const { data, error } = await db.from('agent_trades').select('*').eq('user_id', userId)
      .order('opened_at', { ascending: false }).limit(200);
    return error ? [] : (data ?? []);
  } catch { return []; }
}

async function runTool(
  db: any, exec: Exec, name: string, a: any, userId: string, ctx: ToolContext = { dryRun: false, confirmation: null }
): Promise<ToolResult> {
  if (a.symbol) a.symbol = String(a.symbol).toUpperCase();
  // B3 é somente leitura/simulação: nunca gera pedido de confirmação nem
  // chega à Bybit, mesmo em modo simulação ou com token já emitido.
  const b3Block = b3ExecutionRefusal(name, a);
  if (b3Block) return { out: b3Block };
  // Execuções reais só depois de confirmação assinada. Em simulação, a mesma
  // proposta é mostrada ao usuário, mas nada é enviado nem gravado.
  if (!ctx.dryRun && CONFIRM_TOOLS.has(name) && !matchesConfirmation(ctx.confirmation, name, a)) {
    return {
      out: `PENDENTE DE CONFIRMAÇÃO: ${describeAction(name, a)}. Nada foi executado; aguarde o usuário clicar em "Confirmar".`,
      pending: { id: crypto.randomUUID(), tool: name, args: { ...a }, summary: describeAction(name, a) },
    };
  }
  switch (name) {
    case 'web_search': return { out: await webSearchFetch(String(a.query ?? '')) };
    case 'fetch_page': return { out: await fetchPage(String(a.url ?? '')) };
    case 'github_repo': return { out: await githubRepo(String(a.owner ?? ''), String(a.repo ?? ''), a.path ? String(a.path) : undefined) };
    case 'youtube_transcript': return { out: await youtubeTranscript(String(a.url ?? '')) };
    case 'get_b3_market': return await runB3Market(db, a);
    case 'get_b3_signals': return await runB3Signals(db, a);
    case 'get_b3_paper_trades': return await runB3PaperTrades(db, userId, a);
    case 'get_b3_paper_report': return await runB3PaperReport(db, userId, a);
    case 'simulate_b3_entries': return await runB3Simulation(db, a);
    case 'compare_b3_strategies': return await runB3Compare(db, a);
    case 'open_b3_paper_trade': return await runB3PaperOpen(db, userId, a, ctx.dryRun);
    case 'close_b3_paper_trade': return await runB3PaperClose(db, userId, a, ctx.dryRun);
    case 'get_b3_news': {
      const r = await fetchB3News({ limit: Math.min(Math.max(Number(a.limit) || 12, 1), 24) });
      if (!r.sources.length) return { out: 'Não consegui carregar as notícias agora (fontes públicas indisponíveis). Tente novamente em alguns minutos.' };
      return {
        out: cut({
          ...r,
          aviso: 'Manchetes de fontes públicas via RSS; não é recomendação. Cite fonte e horário e confirme na matéria original.',
        }),
      };
    }
    case 'get_positions': return { out: cut(await safe(exec('get_positions'))) };
    case 'get_balance': return { out: cut(await safe(exec('get_balance'))) };
    case 'get_ticker': {
      if (isB3LikeSymbol(a.symbol)) return { out: cut(await readB3Ticker(db, String(a.symbol))) };
      return { out: cut(await safe(exec('get_ticker', { symbol: a.symbol }))) };
    }
    case 'get_closed_pnl': return { out: cut(await safe(exec('get_closed_pnl', { limit: Math.min(Number(a.limit) || 50, 100) }))) };
    case 'check_api': return { out: cut(await apiStatus(exec)) };
    case 'get_strategy_config': {
      const [x, y, z] = await Promise.all([
        db.from('auto_trader_config').select('*').limit(1),
        db.from('aggressive_trading_config').select('*').limit(1),
        db.from('ml_adaptive_config').select('*').order('updated_at', { ascending: false }).limit(1),
      ]);
      return { out: cut({ auto_trader_config: x.data, aggressive_trading_config: y.data, ml: z.data }) };
    }
    case 'scan_market': {
      const r = await safe(exec('get_tickers'));
      if (!r.ok) return { out: cut(r) };
      const list = (r.data || []).filter((t: any) => String(t.symbol).endsWith('USDT'))
        .sort((p: any, q: any) => Number(q.turnover24h) - Number(p.turnover24h)).slice(0, Math.min(Number(a.top) || 30, 60))
        .map((t: any) => ({ s: t.symbol, p: t.lastPrice, chg: (Number(t.price24hPcnt) * 100).toFixed(2) + '%', vol: Math.round(Number(t.turnover24h) / 1e6) + 'M', fund: t.fundingRate }));
      return { out: cut(list) };
    }
    case 'get_indicators': {
      if (!a.symbol) return { out: 'Informe o símbolo (ex.: BTCUSDT).' };
      if (isB3LikeSymbol(a.symbol)) {
        return { out: 'Para B3 (WIN/WDO) use get_b3_market: cotações RTD e candles de 1 min do Profit Pro. Indicadores do chat são calculados só para cripto na Bybit.' };
      }
      const allowed = ['1', '3', '5', '15', '30', '60', '120', '240', '360', 'D', 'W', 'M'];
      const interval = allowed.includes(String(a.interval ?? '5')) ? String(a.interval ?? '5') : '5';
      const limit = Math.min(Math.max(Number(a.limit) || 200, 30), 1000);
      const r = await safe(exec('get_klines', { symbol: a.symbol, interval, limit }));
      if (!r.ok) return { out: cut(r) };
      const candles = candlesFromBybitKlines(r.data);
      if (candles.length < 15) return { out: `Bybit devolveu apenas ${candles.length} velas; preciso de pelo menos 15.` };

      const ind = indicatorSummary(candles);
      const bb = ind.bollinger && typeof ind.bollinger === 'object' ? ind.bollinger as { widthPct: number } : null;
      const ticker = await safe(exec('get_ticker', { symbol: a.symbol }));
      const t = Array.isArray(ticker.data) ? ticker.data[0] : ticker.data;
      const bid = toNum(t?.bid1Price);
      const ask = toNum(t?.ask1Price);
      const spreadPct = bid && ask && bid + ask > 0 ? (Math.abs(ask - bid) / ((ask + bid) / 2)) * 100 : undefined;
      const market = {
        price: toNum(ind.preco),
        ema20: toNum(ind.ema20),
        ema50: toNum(ind.ema50),
        adx: toNum(ind.adx14),
        atrPct: toNum(ind.atrPct),
        bbWidthPct: bb?.widthPct,
        rsi: toNum(ind.rsi14),
        rvol: toNum(ind.rvol20),
        spreadPct,
      };
      const state = await readAgentState(db, userId, a.symbol);
      const recent = await readAgentTrades(db, userId);
      const review = dailyReview(recent);
      const gate = guardFromState(state, market, new Date().getUTCHours(), new Date(), review.trades ? review.winRate : undefined);
      return { out: cut({ simbolo: a.symbol, interval, velas: candles.length, indicadores: ind, gate }) };
    }
    case 'agent_status': {
      const states = await readAgentState(db, userId, a.symbol);
      const trades = await readAgentTrades(db, userId);
      const review = dailyReview(trades);
      const rows = Array.isArray(states) ? states : states ? [states] : [];
      const state = a.symbol ? rows[0] ?? { symbol: a.symbol } : rows[0];
      const gate = state?.symbol
        ? guardFromState(state, {}, new Date().getUTCHours(), new Date(), review.trades ? review.winRate : undefined)
        : null;
      return { out: cut({ estados: rows.slice(0, 20), gate, rotina: review, ultimos_trades: trades.slice(0, 10) }) };
    }
    case 'agent_record_result': {
      if (!a.symbol || !['win', 'loss', 'stop'].includes(String(a.result))) {
        return { out: 'Use symbol e result (win, loss ou stop).' };
      }
      const pnl = toNum(a.pnlPct);
      if (pnl === undefined) return { out: 'Informe pnlPct numérico.' };
      const current = await readAgentState(db, userId, a.symbol) ?? { symbol: a.symbol };
      const next = applyTradeResult(current, String(a.result), pnl);
      if (ctx.dryRun) return { out: cut({ simulacao: true, salvo: false, estado: next, aviso: 'Nada foi salvo (modo simulação).' }) };
      const saved = await safe(db.from('agent_state').upsert({ ...next, user_id: userId, updated_at: new Date().toISOString() }, { onConflict: 'user_id,symbol' }));
      const kind = next.blacklisted ? 'blacklist' : next.kill_until ? 'kill_switch' : 'loop';
      await safe(db.from('agent_routine_log').insert({ user_id: userId, kind, summary: `${a.symbol} ${a.result} ${pnl.toFixed(2)}%`, payload: next }));
      return { out: cut({ salvo: saved.ok, estado: next, erro: saved.ok ? undefined : saved.error }) };
    }
    case 'daily_review': {
      const trades = await readAgentTrades(db, userId);
      const review = dailyReview(trades);
      const balance = await safe(exec('get_balance'));
      const payload = {
        revisao: review,
        saldo: balance.ok ? balance.data : balance.error,
        locale: 'UTC',
        gerado_em: new Date().toISOString(),
      };
      if (ctx.dryRun) return { out: cut({ ...payload, log_salvo: false, simulacao: true, aviso: 'Nada foi salvo (modo simulação).' }) };
      const kind = review.killActive ? 'kill_switch' : 'daily';
      const saved = await safe(db.from('agent_routine_log').insert({
        user_id: userId,
        kind,
        summary: `${review.trades} trades, win rate ${review.winRate.toFixed(1)}%, P&L ${review.dailyPnlPct.toFixed(2)}%`,
        payload,
      }));
      return { out: cut({ ...payload, log_salvo: saved.ok }) };
    }
    case 'execute_order': {
      const requestedLev = Number(a.leverage) || RISK.minLeverage;
      if (requestedLev > LIMITS.hardMaxLeverage) return { out: `RECUSADO: alavancagem ${requestedLev}x acima do teto duro ${LIMITS.hardMaxLeverage}x` };
      const lev = clampLeverage(requestedLev);
      const t = await safe(exec('get_ticker', { symbol: a.symbol }));
      const price = Number(a.price) || Number(t.data?.[0]?.lastPrice);
      if (!price) return { out: 'RECUSADO: não consegui o preço atual' };

      // Gate de memória: kill switch, blacklist e horários precisam valer
      // aqui, independentemente do que o modelo decidiu.
      const state = await readAgentState(db, userId, a.symbol);
      const recent = await readAgentTrades(db, userId);
      const review = dailyReview(recent);
      const gate = guardFromState(state, { price }, new Date().getUTCHours(), new Date(), review.trades ? review.winRate : undefined);
      if (!gate.tradable) return { out: `BLOQUEADO: ${gate.reasons.join('; ')}` };

      const sl = Number(a.stopLoss);
      const dist = Math.abs(price - sl) / price * 100;
      if (!sl || (a.side === 'Buy' ? sl >= price : sl <= price)) return { out: 'RECUSADO: stop loss ausente ou do lado errado' };
      if (dist > LIMITS.maxStopPct) return { out: `RECUSADO: stop a ${dist.toFixed(2)}% (máx ${LIMITS.maxStopPct}%)` };

      // Position sizing: quantidade nunca pode arriscar mais que 0,5% da banca.
      const bal = await safe(exec('get_balance'));
      const balObj = Array.isArray(bal.data) ? bal.data[0] : bal.data;
      const equity = Number(balObj?.totalEquity ?? balObj?.usdtBalance ?? 0);
      const maxQty = maxRiskQuantity(equity, price, sl);
      const qty = Number(a.qty);
      if (maxQty > 0 && qty > maxQty) {
        return { out: `RECUSADO: ${qty} ${a.symbol} excede o risco de ${LIMITS.maxRiskPct}% da banca (máx ${maxQty.toFixed(6)})` };
      }

      const summary = describeAction(name, a);
      if (ctx.dryRun) {
        return {
          out: cut({ simulacao: true, acao: summary, simbolo: a.symbol, preco: price, quantidade: qty, stop: sl, alavancagem: lev, motivo: a.reason, aviso: 'Nenhuma ordem foi enviada e nada foi salvo (modo simulação).' }),
          action: { summary, ok: true, simulated: true },
        };
      }
      await safe(exec('set_leverage', { symbol: a.symbol, leverage: lev }));
      const r = await safe(exec('place_order', { symbol: a.symbol, side: a.side, qty, orderType: a.orderType || 'Market', price: a.price, stopLoss: sl, takeProfit: a.takeProfit }));
      if (r.ok) {
        // Memória persistida para que dailyReview e os gates futuros tenham dados.
        await safe(db.from('agent_trades').insert({
          user_id: userId,
          symbol: a.symbol,
          side: a.side === 'Buy' ? 'Buy' : 'Sell',
          entry: price,
          stop_loss: sl,
          qty,
          result: 'open',
          opened_at: new Date().toISOString(),
        }));
        await safe(db.from('agent_state').upsert({
          user_id: userId,
          symbol: a.symbol,
          last_signal_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }, { onConflict: 'user_id,symbol' }));
      }
      return { out: cut(r), action: { summary, ok: r.ok } };
    }
    case 'execute_close': {
      const summary = describeAction(name, a);
      const t = await safe(exec('get_ticker', { symbol: a.symbol }));
      const closePrice = Number(Array.isArray(t.data) ? t.data[0]?.lastPrice : t.data?.lastPrice);
      if (ctx.dryRun) {
        return {
          out: cut({ simulacao: true, acao: summary, simbolo: a.symbol, preco: closePrice, memoria_atualizada: false, aviso: 'Nenhuma ordem foi enviada e nada foi salvo (modo simulação).' }),
          action: { summary, ok: true, simulated: true },
        };
      }
      const r = await safe(exec('close_position', { symbol: a.symbol, side: a.side, qty: a.qty }));

      let memorySaved = false;
      if (r.ok && closePrice > 0) {
        try {
          const open = await db.from('agent_trades').select('id, entry, side')
            .eq('user_id', userId).eq('symbol', a.symbol).eq('side', a.side).eq('result', 'open')
            .order('opened_at', { ascending: false }).limit(1);
          const row = open.data?.[0];
          if (row?.entry) {
            const entry = Number(row.entry);
            const pnlPct = a.side === 'Buy'
              ? ((closePrice - entry) / entry) * 100
              : ((entry - closePrice) / entry) * 100;
            const result = pnlPct >= 0 ? 'win' : 'loss';
            const updated = await db.from('agent_trades').update({
              result,
              pnl_pct: pnlPct,
              closed_at: new Date().toISOString(),
            }).eq('id', row.id);
            if (!updated.error) {
              memorySaved = true;
              const state = await readAgentState(db, userId, a.symbol);
              const next = applyTradeResult(state ?? { symbol: a.symbol }, result, pnlPct);
              await safe(db.from('agent_state').upsert({ ...next, user_id: userId, updated_at: new Date().toISOString() }, { onConflict: 'user_id,symbol' }));
              await safe(db.from('agent_routine_log').insert({
                user_id: userId,
                kind: 'loop',
                summary: `${a.symbol} fechado ${result} ${pnlPct.toFixed(2)}%`,
                payload: { entry, close: closePrice, pnlPct, result },
              }));
            }
          }
        } catch { /* memória não pode impedir o fechamento já executado */ }
      }
      return { out: cut({ ...r, memoria_atualizada: memorySaved }), action: { summary, ok: r.ok } };
    }
    case 'execute_set_stop': {
      const summary = describeAction(name, a);
      if (ctx.dryRun) {
        return {
          out: cut({ simulacao: true, acao: summary, simbolo: a.symbol, stop: a.stopLoss, takeProfit: a.takeProfit, aviso: 'Nenhuma ordem foi enviada e nada foi salvo (modo simulação).' }),
          action: { summary, ok: true, simulated: true },
        };
      }
      const r = await safe(exec('set_trading_stop', { symbol: a.symbol, stopLoss: a.stopLoss, takeProfit: a.takeProfit }));
      return { out: cut(r), action: { summary, ok: r.ok } };
    }
  }
  return { out: 'ferramenta desconhecida' };
}

// Importado sob demanda para que os helpers puros de confirmação possam ser
// testados com Bun sem resolver o specifier npm: do runtime do Deno.
async function createDb() {
  const { createClient } = await import('npm:@supabase/supabase-js@2');
  return createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
}

export type ChatCaller = { userId: string | null; internal: boolean };

export async function handleTradingChat(req: Request, exec: Exec, caller: ChatCaller): Promise<Response> {
  try {
    // A identidade vem do token já verificado por requireAdmin (no entrypoint
    // da função); o chat nunca deriva usuário do corpo nem cai em ANON_ID sem
    // autorização. Chamadas internas com service role usam o usuário sistema.
    if (!caller || (!caller.userId && !caller.internal)) {
      return json({ error: 'Acesso restrito a administradores.' }, 403);
    }
    const db = await createDb();
    const userId = caller.userId ?? ANON_ID;
    const body = await req.json().catch(() => ({}));
    const action = body?.action;
    const signKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

    if (action === 'chat_history') {
      const { data, error } = await db.from('trading_chat_messages').select('*').eq('user_id', userId).order('created_at').limit(300);
      if (error) throw error;
      return json({ messages: data });
    }
    if (action === 'chat_api_status') return json(await apiStatus(exec));
    if (action === 'chat_clear') {
      const { error } = await db.from('trading_chat_messages').delete().eq('user_id', userId);
      if (error) throw error;
      return json({ ok: true });
    }
    if (action === 'chat_cancel') {
      const token = typeof body?.token === 'string' ? body.token : '';
      const c = await verifyConfirmationToken(token, userId, signKey);
      const summary = c ? describeAction(c.tool, c.args) : 'Ação pendente';
      // Baixa o status da proposta original para que os botões desapareçam e o
      // token não possa ser reutilizado.
      if (token) {
        await db.from('trading_chat_messages')
          .update({ proposal_status: 'cancelled' })
          .eq('user_id', userId).eq('proposal->>token', token).eq('proposal_status', 'pending')
          .then(() => {}, () => {});
      }
      const { error } = await db.from('trading_chat_messages').insert({
        user_id: userId, role: 'assistant', content: 'Ação cancelada pelo usuário. Nada foi executado.',
        proposal: { summary, token }, proposal_status: 'cancelled',
      });
      if (error) throw error;
      return json({ ok: true, cancelled: true });
    }
    if (action !== 'chat_send') return json({ error: 'Ação inválida' }, 400);

    const text = String(body.message || '').trim().slice(0, 12000);
    if (!text) return json({ error: 'Mensagem vazia' }, 400);
    const dryRun = body.dry_run === true;

    // A confirmação executa exatamente a ação assinada, sem nova rodada da IA.
    // Os gates são reaplicados dentro de runTool, no instante da confirmação.
    if (body.confirmation !== undefined && dryRun) {
      return json({ error: 'Modo simulação não aceita confirmação de ordem.' }, 400);
    }
    if (body.confirmation !== undefined) {
      const c = await verifyConfirmationToken(body.confirmation, userId, signKey);
      if (!c) return json({ error: 'Confirmação inválida ou expirada. Peça uma nova confirmação.' }, 400);
      // Uso único: um token cancelado ou já executado nunca pode ser repetido.
      const { data: prior } = await db.from('trading_chat_messages')
        .select('proposal_status')
        .eq('user_id', userId)
        .eq('proposal->>token', String(body.confirmation))
        .limit(1);
      if (prior?.some((row: any) => isConsumedConfirmation(row.proposal_status))) {
        return json({ error: 'Esta confirmação já foi usada. Peça uma nova confirmação.' }, 400);
      }
      const r = await runTool(db, exec, c.tool, { ...c.args }, userId, { dryRun: false, confirmation: c });
      // A proposta original deixa de ficar pendente, mesmo se os gates
      // recusarem a ordem no instante da confirmação.
      await db.from('trading_chat_messages')
        .update({ proposal_status: r.action?.ok ? 'executed' : 'failed' })
        .eq('user_id', userId).eq('proposal->>token', String(body.confirmation)).eq('proposal_status', 'pending')
        .then(() => {}, () => {});
      const rows = [
        { user_id: userId, role: 'user', content: text },
        {
          user_id: userId, role: 'assistant', content: r.out,
          proposal: { summary: describeAction(c.tool, c.args) },
          proposal_status: r.action?.ok ? 'executed' : 'failed',
        },
      ];
      const { error } = await db.from('trading_chat_messages').insert(rows);
      if (error) throw error;
      return json({ ok: true, confirmed: true, reply: r.out, action: r.action ?? null });
    }

    // Em simulação nada é gravado: nem mensagens, nem memória do agente.
    if (!dryRun) {
      const { error: insErr } = await db.from('trading_chat_messages').insert({ user_id: userId, role: 'user', content: text });
      if (insErr) throw insErr;
    }
    const { data: hist } = await db.from('trading_chat_messages').select('role, content, proposal, proposal_status').eq('user_id', userId).order('created_at', { ascending: false }).limit(30);
    // Em simulação a mensagem atual não é gravada no banco; ela entra aqui na
    // memória do prompt para o modelo responder ao pedido atual (não só ao histórico).
    const history = dryRun ? [{ role: 'user', content: text }, ...(hist || [])] : (hist || []);
    const modeRule = dryRun
      ? '\n\nMODO SIMULAÇÃO: você pode chamar execute_order/execute_close/execute_set_stop/open_b3_paper_trade apenas para mostrar o que faria; o servidor não envia ordens nem grava nada. Diga claramente que foi uma simulação.'
      : '\n\nToda execução real exige confirmação explícita: ao chamar execute_order/execute_close/execute_set_stop, o servidor devolve um pedido de confirmação. Nunca afirme que uma ordem foi executada antes do usuário confirmar.';
    const messages: any[] = [{ role: 'system', content: SYSTEM + modeRule }, ...history.reverse().map((m: any) => ({
      role: m.role, content: m.content + (m.proposal ? `\n[ação ${m.proposal.summary}: ${m.proposal_status}]` : ''),
    }))];

    const actions: NonNullable<ToolResult['action']>[] = [];
    const pendings: PendingAction[] = [];
    let reply = '';
    for (let i = 0; i < 6; i++) {
      const res = await aiFetch({
        method: 'POST',
        headers: { Authorization: `Bearer ${Deno.env.get('LOVABLE_API_KEY')}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'google/gemini-3.8-flash', messages, tools: TOOLS }),
      });
      if (!res.ok) {
        // O corpo do provedor pode conter URL, chave ou detalhe interno: fica
        // só no log do servidor e nunca volta para o cliente.
        await res.text().catch(() => '');
        console.warn(`[trading-chat] provedor de IA respondeu HTTP ${res.status}`);
        const status = res.status === 402 || res.status === 429 ? res.status : 503;
        return json({
          error: res.status === 402
            ? 'Créditos de IA esgotados'
            : res.status === 429
              ? 'Muitas mensagens, aguarde um pouco'
              : 'IA indisponível no momento. Tente novamente.',
        }, status);
      }
      const m = (await res.json()).choices?.[0]?.message;
      if (!m) break;
      const calls = m.tool_calls || [];
      if (!calls.length) { reply = m.content || ''; break; }
      messages.push({ role: 'assistant', content: m.content || '', tool_calls: calls });
      for (const c of calls) {
        let args: any = {}; try { args = JSON.parse(c.function.arguments || '{}'); } catch { /* */ }
        const r = await runTool(db, exec, c.function.name, args, userId, { dryRun, confirmation: null });
        // A simulação devolve a ação estruturada para a UI desenhar o gráfico
        // sem executar ordem nem gravar nada.
        if (r.action) actions.push({ ...r.action, tool: c.function.name, args });
        if (r.pending) pendings.push(r.pending);
        messages.push({ role: 'tool', tool_call_id: c.id, content: r.out });
      }
    }

    if (dryRun) return json({ ok: true, dryRun: true, reply: reply || 'Sem resposta.', simulated: actions });

    const signed = await Promise.all(pendings.map(async (p) => ({
      ...p,
      token: await makeConfirmationToken(
        { tool: p.tool, args: p.args, u: userId, exp: Date.now() + CONFIRM_TTL_MS, id: p.id }, signKey
      ),
    })));
    const rows: any[] = actions.map((a) => ({
      user_id: userId, role: 'assistant', content: '',
      proposal: { summary: a.summary }, proposal_status: a.ok ? 'executed' : 'failed',
    }));
    for (const p of signed) {
      rows.push({
        user_id: userId, role: 'assistant', content: `Aguardando confirmação: ${p.summary}`,
        proposal: { summary: p.summary, tool: p.tool, args: p.args, token: p.token },
        proposal_status: 'pending',
      });
    }
    rows.push({ user_id: userId, role: 'assistant', content: reply || 'Sem resposta.' });
    const { error } = await db.from('trading_chat_messages').insert(rows);
    if (error) throw error;
    return json({ ok: true, needs_confirmation: signed.length > 0, pending: signed });
  } catch (e) {
    console.error('[trading-chat]', e instanceof Error ? e.message : 'erro desconhecido');
    return json({ error: 'Não foi possível processar a mensagem. Tente novamente.' }, 500);
  }
}
