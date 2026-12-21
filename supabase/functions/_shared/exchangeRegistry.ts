/**
 * Registro único de venues suportadas.
 *
 * Regras de segurança:
 * - Bybit mantém o caminho real existente (HMAC v2) e não é alterado aqui.
 * - Toda venue nova começa em SIMULAÇÃO. Só vira real quando a variável
 *   `<ID>_ENABLE_LIVE` for explicitamente "true" e as credenciais existirem.
 * - B3 é somente sinais/simulação: corretoras brasileiras não expõem API
 *   pública de ordens para pessoa física neste projeto.
 */

export type ExchangeId = 'BYBIT' | 'BINANCE' | 'OKX' | 'BITGET' | 'KUCOIN' | 'GATEIO' | 'B3' | 'BYBIT_TESTNET' | 'BINANCE_TESTNET';

export type ExchangeKind = 'crypto-perp' | 'b3-futures';

export interface ExchangeSpec {
  id: ExchangeId;
  name: string;
  kind: ExchangeKind;
  /** Símbolos conhecidos; na B3, a vigência é filtrada por isB3Symbol. */
  symbols: string[];
  keyEnv: string;
  secretEnv: string;
  passphraseEnv?: string;
  liveFlagEnv: string;
  /** true somente para a Bybit, que já opera com credenciais configuradas. */
  liveByDefault: boolean;
  supportsOrders: boolean;
  /** Venue de testnet/paper: nunca envia ordem real, mesmo com dry_run=false. */
  paper?: boolean;
  baseUrl?: string;
  quoteCurrency: string;
  /** Corretoras B3 que podem ser exibidas como destino dos sinais. */
  brokers?: string[];
}

/** Vigência civil (Brasília) de cada contrato B3; datas inclusivas. */
export interface B3Contract {
  symbol: string;
  validFrom: string; // YYYY-MM-DD
  expiresAt: string; // YYYY-MM-DD
  ativo: boolean;
}

/**
 * Datas sem pregão na B3: feriados nacionais, Carnaval, Sexta-feira Santa,
 * Corpus Christi e vésperas de Natal/Ano-Novo (24 e 31/12), em Brasília.
 * Calendário oficial B3 2026/2027 e feriados nacionais 2028/2029.
 */
export const B3_HOLIDAYS: ReadonlySet<string> = new Set([
  // 2026
  '2026-01-01', '2026-02-16', '2026-02-17', '2026-04-03', '2026-04-21', '2026-05-01',
  '2026-06-04', '2026-09-07', '2026-10-12', '2026-11-02', '2026-11-20',
  '2026-12-24', '2026-12-25', '2026-12-31',
  // 2027
  '2027-01-01', '2027-02-08', '2027-02-09', '2027-03-26', '2027-04-21', '2027-05-01',
  '2027-05-27', '2027-09-07', '2027-10-12', '2027-11-02', '2027-11-15', '2027-11-20',
  '2027-12-24', '2027-12-25', '2027-12-31',
  // 2028
  '2028-01-01', '2028-02-28', '2028-02-29', '2028-04-14', '2028-04-21', '2028-05-01',
  '2028-06-15', '2028-09-07', '2028-10-12', '2028-11-02', '2028-11-15', '2028-11-20',
  '2028-12-24', '2028-12-25', '2028-12-31',
  // 2029
  '2029-01-01', '2029-02-12', '2029-02-13', '2029-03-30', '2029-04-21', '2029-05-01',
  '2029-05-31', '2029-09-07', '2029-10-12', '2029-11-02', '2029-11-15', '2029-11-20',
  '2029-12-24', '2029-12-25', '2029-12-31',
]);

/** Quarta-feira de Cinzas: o pregão começa às 13:00 BRT (fecha 17:50). */
export const B3_LATE_OPEN_DAYS: ReadonlySet<string> = new Set([
  '2026-02-18', '2027-02-10', '2028-03-01', '2029-02-14',
]);

const B3_DAY_MS = 86_400_000;
const B3_MONTH_LETTERS = 'FGHJKMNQUVXZ';
/** Meses de vencimento do WIN: pares (fev, abr, jun, ago, out, dez). */
const B3_WIN_MONTHS = [2, 4, 6, 8, 10, 12] as const;
const B3_SCHEDULE_END = '2029-12-31';

const b3IsoUtc = (date: Date) => date.toISOString().slice(0, 10);
const b3FromUtc = (isoDay: string) => new Date(`${isoDay}T00:00:00Z`);
const b3AddDays = (isoDay: string, days: number) =>
  b3IsoUtc(new Date(b3FromUtc(isoDay).getTime() + days * B3_DAY_MS));
const b3Pad2 = (n: number) => String(n).padStart(2, '0');
const b3WeekdayUtc = (isoDay: string) => b3FromUtc(isoDay).getUTCDay();

/** Pregão B3: segunda a sexta, exceto feriados e 24/31 de dezembro. */
export function isB3TradingDay(isoDay: string): boolean {
  const weekday = b3WeekdayUtc(isoDay);
  return weekday >= 1 && weekday <= 5 && !B3_HOLIDAYS.has(isoDay);
}

/** WIN: quarta-feira mais próxima do dia 15 do mês par (feriado → próxima sessão). */
function b3WinExpiry(year: number, month: number): string {
  const fifteenth = `${year}-${b3Pad2(month)}-15`;
  let offset = (3 - b3WeekdayUtc(fifteenth) + 7) % 7;
  if (offset > 3) offset -= 7;
  let expiry = b3AddDays(fifteenth, offset);
  while (!isB3TradingDay(expiry)) expiry = b3AddDays(expiry, 1);
  return expiry;
}

/** WDO: primeiro dia útil do mês de vencimento. */
function b3WdoExpiry(year: number, month: number): string {
  let expiry = `${year}-${b3Pad2(month)}-01`;
  while (!isB3TradingDay(expiry)) expiry = b3AddDays(expiry, 1);
  return expiry;
}

/**
 * Agenda gerada pelas regras da B3: WIN vence nos meses pares na quarta mais
 * próxima do dia 15; WDO vence todo mês no primeiro dia útil; o contrato
 * seguinte vale a partir do dia depois do vencimento do anterior. Começa em
 * WINZ26/WDOZ26 (01/01/2026) e cobre até dezembro de 2029. WINF27 não existe:
 * janeiro não é mês de vencimento do mini índice.
 */
function buildB3Contracts(): B3Contract[] {
  const entries: Array<{ symbol: string; validFrom: string; expiresAt: string }> = [
    { symbol: 'WINZ26', validFrom: '2026-01-01', expiresAt: '2026-12-16' },
    { symbol: 'WDOZ26', validFrom: '2026-01-01', expiresAt: '2026-12-01' },
  ];
  const append = (expiries: Array<{ symbol: string; expiresAt: string }>) => {
    const previous = entries
      .filter((entry) => entry.symbol.startsWith(expiries[0].symbol.slice(0, 3)))
      .map((entry) => entry.expiresAt)
      .sort();
    let previousTo = previous[previous.length - 1];
    for (const { symbol, expiresAt } of expiries) {
      if (expiresAt <= previousTo || expiresAt > B3_SCHEDULE_END) continue;
      const validFrom = b3AddDays(previousTo, 1);
      if (validFrom > B3_SCHEDULE_END) break;
      entries.push({ symbol, validFrom, expiresAt });
      previousTo = expiresAt;
    }
  };
  const win: Array<{ symbol: string; expiresAt: string }> = [];
  const wdo: Array<{ symbol: string; expiresAt: string }> = [];
  for (let year = 2027; year <= 2029; year += 1) {
    for (const month of B3_WIN_MONTHS) {
      win.push({
        symbol: `WIN${B3_MONTH_LETTERS[month - 1]}${String(year).slice(-2)}`,
        expiresAt: b3WinExpiry(year, month),
      });
    }
    for (let month = 1; month <= 12; month += 1) {
      wdo.push({
        symbol: `WDO${B3_MONTH_LETTERS[month - 1]}${String(year).slice(-2)}`,
        expiresAt: b3WdoExpiry(year, month),
      });
    }
  }
  append(win);
  append(wdo);
  return entries.map((entry) => ({ ...entry, ativo: true }));
}

/**
 * Registro dos contratos B3 (espelha a agenda do painel e a tabela
 * public.b3_contracts). WINZ25/WDOF26 e WINF27 nunca são aceitos.
 */
export const B3_CONTRACTS: readonly B3Contract[] = buildB3Contracts();

/** Contratos vigentes e agendados (para registry/UI); a vigência é checada por isB3Symbol. */
export const B3_SYMBOLS: readonly string[] = B3_CONTRACTS.map((c) => c.symbol);

/** Data civil de Brasília, no formato YYYY-MM-DD (comparável lexicograficamente). */
function b3TradingDate(date: Date): string | null {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Registro único de venues; a B3 usa os contratos acima, sem ordens reais. */
export const SUPPORTED_EXCHANGES: readonly ExchangeSpec[] = [
  {
    id: 'BYBIT', name: 'Bybit', kind: 'crypto-perp',
    symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
    keyEnv: 'BYBIT_API_KEY', secretEnv: 'BYBIT_API_SECRET',
    liveFlagEnv: 'BYBIT_ENABLE_LIVE', liveByDefault: true,
    supportsOrders: true, baseUrl: 'https://api.bybit.com', quoteCurrency: 'USDT',
  },
  {
    id: 'BINANCE', name: 'Binance Futures', kind: 'crypto-perp',
    symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
    keyEnv: 'BINANCE_API_KEY', secretEnv: 'BINANCE_API_SECRET',
    liveFlagEnv: 'BINANCE_ENABLE_LIVE', liveByDefault: false,
    supportsOrders: true, baseUrl: 'https://fapi.binance.com', quoteCurrency: 'USDT',
  },
  {
    id: 'OKX', name: 'OKX', kind: 'crypto-perp',
    symbols: ['BTC-USDT-SWAP', 'ETH-USDT-SWAP', 'SOL-USDT-SWAP'],
    keyEnv: 'OKX_API_KEY', secretEnv: 'OKX_API_SECRET',
    passphraseEnv: 'OKX_API_PASSPHRASE', liveFlagEnv: 'OKX_ENABLE_LIVE',
    liveByDefault: false, supportsOrders: true,
    baseUrl: 'https://www.okx.com', quoteCurrency: 'USDT',
  },
  {
    id: 'BITGET', name: 'Bitget', kind: 'crypto-perp',
    symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
    keyEnv: 'BITGET_API_KEY', secretEnv: 'BITGET_API_SECRET',
    passphraseEnv: 'BITGET_API_PASSPHRASE', liveFlagEnv: 'BITGET_ENABLE_LIVE',
    liveByDefault: false, supportsOrders: true,
    baseUrl: 'https://api.bitget.com', quoteCurrency: 'USDT',
  },
  {
    id: 'KUCOIN', name: 'KuCoin Futures', kind: 'crypto-perp',
    symbols: ['XBTUSDTM', 'ETHUSDTM', 'SOLUSDTM'],
    keyEnv: 'KUCOIN_API_KEY', secretEnv: 'KUCOIN_API_SECRET',
    passphraseEnv: 'KUCOIN_API_PASSPHRASE', liveFlagEnv: 'KUCOIN_ENABLE_LIVE',
    liveByDefault: false, supportsOrders: true,
    baseUrl: 'https://api-futures.kucoin.com', quoteCurrency: 'USDT',
  },
  {
    id: 'GATEIO', name: 'Gate.io Futures', kind: 'crypto-perp',
    symbols: ['BTC_USDT', 'ETH_USDT', 'SOL_USDT'],
    keyEnv: 'GATEIO_API_KEY', secretEnv: 'GATEIO_API_SECRET',
    liveFlagEnv: 'GATEIO_ENABLE_LIVE', liveByDefault: false,
    supportsOrders: true, baseUrl: 'https://api.gateio.ws', quoteCurrency: 'USDT',
  },
  {
    id: 'B3', name: 'B3 (WIN/WDO)', kind: 'b3-futures',
    symbols: [...B3_SYMBOLS],
    keyEnv: 'B3_API_KEY', secretEnv: 'B3_API_SECRET',
    liveFlagEnv: 'B3_ENABLE_LIVE', liveByDefault: false,
    supportsOrders: false, quoteCurrency: 'BRL',
    brokers: ['XP', 'Inter', 'Rico', 'Genial'],
  },
  {
    id: 'BYBIT_TESTNET', name: 'Bybit Testnet', kind: 'crypto-perp',
    symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
    keyEnv: 'BYBIT_TESTNET_API_KEY', secretEnv: 'BYBIT_TESTNET_API_SECRET',
    liveFlagEnv: 'BYBIT_TESTNET_ENABLE_LIVE', liveByDefault: false,
    supportsOrders: false, paper: true,
    baseUrl: 'https://api-testnet.bybit.com', quoteCurrency: 'USDT',
  },
  {
    id: 'BINANCE_TESTNET', name: 'Binance Testnet', kind: 'crypto-perp',
    symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
    keyEnv: 'BINANCE_TESTNET_API_KEY', secretEnv: 'BINANCE_TESTNET_API_SECRET',
    liveFlagEnv: 'BINANCE_TESTNET_ENABLE_LIVE', liveByDefault: false,
    supportsOrders: false, paper: true,
    baseUrl: 'https://testnet.binancefuture.com', quoteCurrency: 'USDT',
  },
];

export function isExchangeId(value: unknown): value is ExchangeId {
  return typeof value === 'string' && SUPPORTED_EXCHANGES.some((s) => s.id === value);
}

export function isPaperExchange(value: unknown): boolean {
  const spec = getExchangeSpec(value);
  return !!spec?.paper;
}

export function getExchangeSpec(value: unknown): ExchangeSpec | null {
  if (!isExchangeId(value)) return null;
  return SUPPORTED_EXCHANGES.find((s) => s.id === value) ?? null;
}

export function isB3Symbol(symbol: unknown, date: Date = new Date()): boolean {
  if (typeof symbol !== 'string') return false;
  const day = b3TradingDate(date);
  if (!day) return false;
  const upper = symbol.trim().toUpperCase();
  return B3_CONTRACTS.some((contract) =>
    contract.ativo &&
    day >= contract.validFrom && day <= contract.expiresAt &&
    (upper === contract.symbol || upper.startsWith(`${contract.symbol}-`)),
  );
}

/** Nunca aceita os contratos legados vencidos (WINZ25/WDOF26). */
export function isExpiredB3Symbol(symbol: unknown): boolean {
  if (typeof symbol !== 'string') return false;
  return /^(WINZ25|WDOF26)(\b|-|$)/i.test(symbol.trim());
}

export function normalizeSymbol(exchange: ExchangeId, symbol: unknown): string {
  if (typeof symbol !== 'string') return '';
  const raw = symbol.trim().toUpperCase();
  if (exchange === 'B3') return raw.split(/[-:]/)[0];
  if (exchange === 'OKX') return raw.replace(/\//g, '-');
  if (exchange === 'GATEIO') return raw.replace(/-/g, '_');
  return raw.replace(/[^A-Z0-9]/g, '');
}

export type EnvReader = (name: string) => string | undefined;

const defaultEnvReader: EnvReader = (name) =>
  typeof Deno === 'undefined' ? undefined : Deno.env.get(name) ?? undefined;

export function exchangeCredentials(spec: ExchangeSpec, readEnv: EnvReader = defaultEnvReader): {
  key: string; secret: string; passphrase: string;
} {
  return {
    key: readEnv(spec.keyEnv) ?? '',
    secret: readEnv(spec.secretEnv) ?? '',
    passphrase: spec.passphraseEnv ? readEnv(spec.passphraseEnv) ?? '' : '',
  };
}

/** Live só com opt-in explícito + credenciais. B3 nunca habilita ordens. */
export function isExchangeLiveEnabled(
  spec: ExchangeSpec,
  readEnv: EnvReader = defaultEnvReader,
): boolean {
  if (!spec.supportsOrders || spec.paper || spec.id === 'B3') return false;
  const creds = exchangeCredentials(spec, readEnv);
  if (!creds.key || !creds.secret) return false;
  if (spec.passphraseEnv && !creds.passphrase) return false;
  if (spec.liveByDefault) return true;
  return (readEnv(spec.liveFlagEnv) ?? '').toLowerCase() === 'true';
}

export function exchangeSummary() {
  return SUPPORTED_EXCHANGES.map((s) => ({
    id: s.id,
    name: s.name,
    kind: s.kind,
    symbols: s.symbols,
    quoteCurrency: s.quoteCurrency,
    supportsOrders: s.supportsOrders,
    simulationOnly: !s.supportsOrders || !!s.paper,
    paper: !!s.paper,
    brokers: s.brokers ?? [],
    credentialNames: [s.keyEnv, s.secretEnv, ...(s.passphraseEnv ? [s.passphraseEnv] : [])],
    enableFlag: s.liveFlagEnv,
  }));
}
