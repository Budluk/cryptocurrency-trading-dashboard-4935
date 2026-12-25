/** Regras puras do módulo B3 (mini índice e mini dólar). Nenhuma ordem é enviada. */
export type B3Asset = 'WIN' | 'WDO';

export const B3_ASSETS: Record<B3Asset, { name: string; pointValue: number; tick: number }> = {
  WIN: { name: 'Mini índice', pointValue: 0.2, tick: 5 },
  WDO: { name: 'Mini dólar', pointValue: 10, tick: 0.5 },
};

/**
 * Datas sem pregão na B3: feriados nacionais, Carnaval, Sexta-feira Santa,
 * Corpus Christi e vésperas de Natal/Ano-Novo (24 e 31/12), no calendário
 * de Brasília. Calendário oficial B3 2026/2027 e feriados nacionais
 * 2028/2029 (Easter: 2026-04-05, 2027-03-28, 2028-04-16, 2029-04-01).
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

const DAY_MS = 86_400_000;
const MONTH_LETTERS = 'FGHJKMNQUVXZ';
/** Meses de vencimento do WIN: pares (fevereiro, abril, junho, agosto, outubro, dezembro). */
const WIN_MONTHS = [2, 4, 6, 8, 10, 12] as const;
const SCHEDULE_END = '2029-12-31';

const isoUtc = (date: Date) => date.toISOString().slice(0, 10);
const fromUtc = (isoDay: string) => new Date(`${isoDay}T00:00:00Z`);
const addDays = (isoDay: string, days: number) => isoUtc(new Date(fromUtc(isoDay).getTime() + days * DAY_MS));
const pad2 = (n: number) => String(n).padStart(2, '0');
const weekdayUtc = (isoDay: string) => fromUtc(isoDay).getUTCDay(); // 0 dom … 6 sáb
const contractId = (asset: B3Asset, year: number, month: number) =>
  `${asset}${MONTH_LETTERS[month - 1]}${String(year).slice(-2)}`;

/** Pregão B3: segunda a sexta, exceto feriados e 24/31 de dezembro. */
export function isB3TradingDay(isoDay: string): boolean {
  const weekday = weekdayUtc(isoDay);
  return weekday >= 1 && weekday <= 5 && !B3_HOLIDAYS.has(isoDay);
}

/**
 * Vencimento do WIN: quarta-feira mais próxima do dia 15 do mês par.
 * Se a data cair em feriado, passa para a próxima sessão.
 */
export function b3WinExpiry(year: number, month: number): string {
  const fifteenth = `${year}-${pad2(month)}-15`;
  let offset = (3 - weekdayUtc(fifteenth) + 7) % 7; // dias até a próxima quarta (0..6)
  if (offset > 3) offset -= 7; // a quarta anterior é mais próxima
  let expiry = addDays(fifteenth, offset);
  while (!isB3TradingDay(expiry)) expiry = addDays(expiry, 1);
  return expiry;
}

/** Vencimento do WDO: primeiro dia útil do mês de vencimento. */
export function b3WdoExpiry(year: number, month: number): string {
  let expiry = `${year}-${pad2(month)}-01`;
  while (!isB3TradingDay(expiry)) expiry = addDays(expiry, 1);
  return expiry;
}

export type B3ContractWindow = { symbol: string; from: string; to: string };

/**
 * Agenda de contratos B3 gerada pelas regras da bolsa:
 * - WIN vence nos meses pares (G, J, M, Q, V, Z) na quarta mais próxima do dia 15;
 * - WDO vence todo mês no primeiro dia útil;
 * - o contrato seguinte passa a valer no dia depois do vencimento do anterior.
 * O histórico começa em WINZ26/WDOZ26 (01/01/2026); WINF27 nunca existiu
 * (janeiro não é mês de vencimento do mini índice). Cobre até dezembro de 2029.
 */
function buildB3ContractSchedule(): B3ContractWindow[] {
  const entries: B3ContractWindow[] = [
    { symbol: 'WINZ26', from: '2026-01-01', to: '2026-12-16' },
    { symbol: 'WDOZ26', from: '2026-01-01', to: '2026-12-01' },
  ];

  const append = (expiries: { symbol: string; to: string }[]) => {
    const previous = entries
      .filter((entry) => entry.symbol.startsWith(expiries[0].symbol.slice(0, 3)))
      .map((entry) => entry.to)
      .sort();
    let previousTo = previous[previous.length - 1];
    for (const { symbol, to } of expiries) {
      if (to <= previousTo || to > SCHEDULE_END) continue;
      const from = addDays(previousTo, 1);
      if (from > SCHEDULE_END) break;
      entries.push({ symbol, from, to });
      previousTo = to;
    }
  };

  const winExpiries: { symbol: string; to: string }[] = [];
  const wdoExpiries: { symbol: string; to: string }[] = [];
  for (let year = 2027; year <= 2029; year += 1) {
    for (const month of WIN_MONTHS) {
      winExpiries.push({ symbol: contractId('WIN', year, month), to: b3WinExpiry(year, month) });
    }
    for (let month = 1; month <= 12; month += 1) {
      wdoExpiries.push({ symbol: contractId('WDO', year, month), to: b3WdoExpiry(year, month) });
    }
  }
  append(winExpiries);
  append(wdoExpiries);
  return entries;
}

/** Contratos cadastrados com vigência (espelha public.b3_contracts). */
export const B3_CONTRACT_SCHEDULE: B3ContractWindow[] = buildB3ContractSchedule();

const brtDate = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);

export function activeContract(asset: B3Asset, now = new Date()): string | null {
  const day = brtDate(now);
  return B3_CONTRACT_SCHEDULE.find((c) => c.symbol.startsWith(asset) && c.from <= day && day <= c.to)?.symbol ?? null;
}

/**
 * Símbolo do contrato no TradingView (ex.: WINZ26 → BMFBOVESPA:WINZ2026).
 * Fora da vigência cadastrada cai no contrato contínuo (WIN1!/WDO1!).
 */
export function tradingViewSymbol(asset: B3Asset, now = new Date()): string {
  const contract = activeContract(asset, now);
  const months = 'FGHJKMNQUVXZ';
  const letter = contract?.charAt(3) ?? '';
  const year = contract?.slice(4);
  if (!contract || !months.includes(letter) || !/^\d{2}$/.test(year ?? '')) {
    return `BMFBOVESPA:${asset}1!`;
  }
  return `BMFBOVESPA:${contract.slice(0, 3)}${letter}20${year}`;
}

const utcDay = (isoDay: string) => Date.parse(`${isoDay}T00:00:00Z`);

/**
 * Dias corridos até o último dia de vigência do contrato ativo.
 * Usa datas BRT para não depender do fuso da máquina.
 */
export function contractExpiry(asset: B3Asset, now = new Date()): { symbol: string; daysLeft: number } | null {
  const symbol = activeContract(asset, now);
  const entry = B3_CONTRACT_SCHEDULE.find((c) => c.symbol === symbol);
  if (!symbol || !entry) return null;
  const daysLeft = Math.round((utcDay(entry.to) - utcDay(brtDate(now))) / DAY_MS);
  return { symbol, daysLeft };
}


export const assetOf = (symbol: string): B3Asset | null =>
  symbol.toUpperCase().startsWith('WIN') ? 'WIN' : symbol.toUpperCase().startsWith('WDO') ? 'WDO' : null;

/** Only unexecuted signals from the current contract can be shown before entry. */
export function latestB3PreEntry<T extends { symbol: string; side: string; executed: boolean; created_at: string }>(
  signals: T[], asset: B3Asset, now = new Date(),
): T | undefined {
  const contract = activeContract(asset, now);
  return signals
    .filter((signal) => signal.symbol === contract && signal.executed === false && ['BUY', 'SELL'].includes(signal.side))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
}

/** Véspera de feriado em dia útil (ex.: 24/12 e 31/12): liquidez reduzida. */
export function isB3HolidayEve(isoDay: string): boolean {
  if (!isB3TradingDay(isoDay)) return false;
  const next = addDays(isoDay, 1);
  const nextWeekday = weekdayUtc(next);
  // Só conta quando o dia seguinte é um dia útil que não terá pregão (feriado).
  return nextWeekday >= 1 && nextWeekday <= 5 && !isB3TradingDay(next);
}

/** Limites do pregão regular em minutos BRT (09:00–17:50; Cinzas abre 13:00). */
export function b3SessionBounds(isoDay: string): { start: number; end: number } | null {
  if (!isB3TradingDay(isoDay)) return null;
  return { start: B3_LATE_OPEN_DAYS.has(isoDay) ? 13 * 60 : 9 * 60, end: 1070 };
}

/** Minutos desde a meia-noite em Brasília para um instante. */
export function b3BrtMinuteOfDay(now = new Date()): number {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return Number(g('hour')) * 60 + Number(g('minute'));
}

/** Pregão: dias úteis B3, 09:00–17:50 BRT (Quarta-feira de Cinzas abre às 13:00). */
export function isB3SessionOpen(now = new Date()): boolean {
  const day = brtDate(now);
  const bounds = b3SessionBounds(day);
  if (!bounds) return false;
  const m = b3BrtMinuteOfDay(now);
  return m >= bounds.start && m <= bounds.end;
}

/** Arredonda um preço para o tick do contrato (5 pts WIN; 0,5 pt WDO). */
export function roundToB3Tick(asset: B3Asset, price: number): number {
  const tick = B3_ASSETS[asset].tick;
  return Math.round(price / tick) * tick;
}

/** Distância em pontos e valor em reais por contrato. */
export function pointsAndValue(asset: B3Asset, from: number, to: number) {
  const points = Math.abs(to - from);
  return { points, brl: points * B3_ASSETS[asset].pointValue };
}
