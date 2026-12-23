import { supabase } from '@/integrations/supabase/client';
import { formatB3Price, formatB3Variation, type B3Quote } from './b3MarketData';

export type B3TrendBias = 'alta' | 'baixa' | 'lateral';

export type B3Trend = {
  bias: B3TrendBias;
  /** Rótulo curto para exibição. */
  label: string;
  /** Posição do último preço na faixa do dia (0 = mínima, 1 = máxima). */
  rangePosition: number | null;
  /** Frase descritiva com os números que justificam a leitura. */
  detail: string;
};

export type B3NewsItem = {
  title: string;
  url: string;
  source: string;
  publishedAt: string | null;
  summary: string;
};

export type B3NewsResult = {
  items: B3NewsItem[];
  sources: string[];
  fetchedAt: string;
};

/** Variação mínima (em %) para classificar o dia como alta/baixa. */
export const B3_TREND_THRESHOLD_PCT = 0.25;

/**
 * Leitura descritiva da tendência intradiária a partir da cotação RTD do dia.
 * Não é recomendação nem sinal: usa só variação vs fechamento anterior, preço
 * vs abertura e posição na faixa (mínima–máxima) do pregão.
 */
export function b3IntradayTrend(quote?: B3Quote | null): B3Trend | null {
  if (!quote || !Number.isFinite(quote.price)) return null;

  const { price, open, high, low, variationPct } = quote;
  const hasRange = high != null && low != null && high > low;
  const rangePosition = hasRange ? Math.min(1, Math.max(0, (price - (low as number)) / ((high as number) - (low as number)))) : null;
  const vsOpen = open != null ? price - open : null;

  const upVsOpen = vsOpen == null || vsOpen >= 0;
  const downVsOpen = vsOpen == null || vsOpen <= 0;
  let bias: B3TrendBias = 'lateral';
  if (variationPct != null) {
    if (variationPct >= B3_TREND_THRESHOLD_PCT && upVsOpen) bias = 'alta';
    else if (variationPct <= -B3_TREND_THRESHOLD_PCT && downVsOpen) bias = 'baixa';
  } else if (vsOpen != null) {
    if (vsOpen > 0) bias = 'alta';
    else if (vsOpen < 0) bias = 'baixa';
  }

  const parts: string[] = [];
  if (variationPct != null) parts.push(`${formatB3Variation(variationPct)} vs fechamento anterior`);
  if (open != null) {
    const side = price > open ? 'acima' : price < open ? 'abaixo' : 'na';
    parts.push(`preço ${side} da abertura (${formatB3Price(open)})`);
  }
  if (rangePosition != null) {
    const zone = rangePosition <= 0.33 ? 'parte baixa' : rangePosition >= 0.66 ? 'parte alta' : 'região média';
    parts.push(`último preço na ${zone} da faixa do dia (${formatB3Price(low as number)}–${formatB3Price(high as number)})`);
  }

  const label = bias === 'alta' ? 'Viés de alta' : bias === 'baixa' ? 'Viés de baixa' : 'Lateral';
  return { bias, label, rangePosition, detail: parts.length ? `${parts.join('; ')}.` : `Último preço ${formatB3Price(price)}.` };
}

const isNewsItem = (value: unknown): value is B3NewsItem => {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.title === 'string' &&
    item.title.trim().length > 0 &&
    typeof item.url === 'string' &&
    /^https?:\/\//i.test(item.url) &&
    typeof item.source === 'string'
  );
};

/** Manchetes recentes de mercado/B3 (RSS público agregado pela edge function). */
export async function fetchB3News(): Promise<B3NewsResult> {
  const { data, error } = await supabase.functions.invoke('bybit-trading', {
    body: { action: 'b3_news', limit: 12 },
  });
  if (error) throw new Error('Não foi possível carregar as notícias agora.');
  const payload = data as { success?: boolean; data?: Partial<B3NewsResult> } | null;
  if (!payload?.success || !payload.data) throw new Error('Não foi possível carregar as notícias agora.');
  const items = (Array.isArray(payload.data.items) ? payload.data.items : [])
    .filter(isNewsItem)
    .map((item) => ({
      title: item.title.trim().slice(0, 200),
      url: item.url,
      source: item.source.trim().slice(0, 60),
      publishedAt: typeof item.publishedAt === 'string' ? item.publishedAt : null,
      summary: typeof item.summary === 'string' ? item.summary.slice(0, 240) : '',
    }));
  return {
    items,
    sources: (Array.isArray(payload.data.sources) ? payload.data.sources : []).filter(
      (source): source is string => typeof source === 'string',
    ),
    fetchedAt: typeof payload.data.fetchedAt === 'string' ? payload.data.fetchedAt : new Date().toISOString(),
  };
}
