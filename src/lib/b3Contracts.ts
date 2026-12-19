/** Regras puras do módulo B3 (mini índice e mini dólar). Nenhuma ordem é enviada. */
export type B3Asset = 'WIN' | 'WDO';

export const B3_ASSETS: Record<B3Asset, { name: string; pointValue: number; tick: number }> = {
  WIN: { name: 'Mini índice', pointValue: 0.2, tick: 5 },
  WDO: { name: 'Mini dólar', pointValue: 10, tick: 0.5 },
};

/** Contratos cadastrados com vigência (espelha b3_contracts). */
export const B3_CONTRACT_SCHEDULE: { symbol: string; from: string; to: string }[] = [
  { symbol: 'WINZ26', from: '2026-01-01', to: '2026-12-16' },
  { symbol: 'WINF27', from: '2026-12-17', to: '2027-01-31' },
  { symbol: 'WDOZ26', from: '2026-01-01', to: '2026-12-01' },
  { symbol: 'WDOF27', from: '2026-12-02', to: '2027-01-31' },
];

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

const DAY_MS = 86_400_000;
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

/** Pregão: seg-sex 09:00–17:50 BRT (mesma janela do servidor). */
export function isB3SessionOpen(now = new Date()): boolean {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  if (g('weekday') === 'Sat' || g('weekday') === 'Sun') return false;
  const m = Number(g('hour')) * 60 + Number(g('minute'));
  return m >= 540 && m <= 1070;
}

/** Distância em pontos e valor em reais por contrato. */
export function pointsAndValue(asset: B3Asset, from: number, to: number) {
  const points = Math.abs(to - from);
  return { points, brl: points * B3_ASSETS[asset].pointValue };
}
