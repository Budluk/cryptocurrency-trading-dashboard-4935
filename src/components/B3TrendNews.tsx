import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronDown, ExternalLink, Minus, Newspaper, TrendingDown, TrendingUp } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { B3_ASSETS, type B3Asset } from '@/lib/b3Contracts';
import {
  brtDateTime,
  formatB3Price,
  formatB3Variation,
  quoteFreshnessLabel,
  type B3Quote,
} from '@/lib/b3MarketData';
import { b3IntradayTrend, fetchB3News, type B3TrendBias } from '@/lib/b3TrendNews';

type Props = {
  quotes: B3Quote[];
  winSymbol: string | null;
  wdoSymbol: string | null;
  /** Só carrega notícias quando o painel da B3 está visível (details aberto). */
  enabled: boolean;
  nowMs: number;
};

const BIAS_TONE: Record<B3TrendBias, string> = {
  alta: 'border-success/50 bg-success/10 text-success',
  baixa: 'border-destructive/50 bg-destructive/10 text-destructive',
  lateral: 'border-border bg-secondary/60 text-muted-foreground',
};

const BIAS_ACCENT: Record<B3TrendBias, string> = {
  alta: 'bg-success',
  baixa: 'bg-destructive',
  lateral: 'bg-muted-foreground/50',
};

const TrendIcon = ({ bias }: { bias: B3TrendBias }) => {
  const className = 'h-3.5 w-3.5';
  if (bias === 'alta') return <TrendingUp aria-hidden="true" className={className} />;
  if (bias === 'baixa') return <TrendingDown aria-hidden="true" className={className} />;
  return <Minus aria-hidden="true" className={className} />;
};

const variationTone = (value: number | null | undefined) =>
  value == null || value === 0 ? 'text-muted-foreground' : value > 0 ? 'text-success' : 'text-destructive';

/**
 * Tendência intradiária (calculada da cotação RTD) em cartões descritivos.
 * Não é recomendação nem sinal.
 */
export const B3TrendCards = ({ quotes, winSymbol, wdoSymbol, nowMs }: Omit<Props, 'enabled'>) => (
  <section aria-label="Tendência do dia" className="rounded-lg border border-border bg-card/40 p-3">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <TrendingUp aria-hidden="true" className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-semibold">Tendência do dia</h3>
        <Badge variant="outline" className="text-[10px] font-normal">
          Intradiário · Profit Pro RTD
        </Badge>
      </div>
      <span className="text-[11px] text-muted-foreground">Leitura descritiva; não é recomendação</span>
    </div>

    <div className="grid gap-3 sm:grid-cols-2">
      {(['WIN', 'WDO'] as const).map((asset: B3Asset) => {
        const info = B3_ASSETS[asset];
        const symbol = asset === 'WIN' ? winSymbol : wdoSymbol;
        const quote = symbol ? quotes.find((item) => item.symbol === symbol) : undefined;
        const trend = b3IntradayTrend(quote);
        if (!quote || !trend) {
          return (
            <article key={asset} className="rounded-lg border border-border bg-secondary/20 p-3.5 text-xs text-muted-foreground">
              <p className="mb-1 text-sm font-medium text-foreground">
                {info.name} <span className="font-normal text-muted-foreground">{symbol ?? ''}</span>
              </p>
              Sem cotação RTD do Profit Pro para calcular a tendência agora.
            </article>
          );
        }
        const fresh = quoteFreshnessLabel(quote.updatedAt, nowMs) === 'bridge ativo';
        const hasRange =
          trend.rangePosition != null && quote.low != null && quote.high != null && quote.high > quote.low;
        const markerPct = hasRange ? Math.min(98, Math.max(2, trend.rangePosition! * 100)) : 50;
        return (
          <article
            key={asset}
            className="relative space-y-2.5 overflow-hidden rounded-lg border border-border bg-secondary/20 p-3.5 pl-4"
          >
            <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1 ${BIAS_ACCENT[trend.bias]}`} />
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <div>
                <p className="text-sm leading-tight">
                  <span className="font-medium">{info.name}</span>{' '}
                  <span className="text-muted-foreground">{quote.symbol}</span>
                </p>
                <Badge variant="outline" className={`mt-1.5 gap-1 ${BIAS_TONE[trend.bias]}`}>
                  <TrendIcon bias={trend.bias} />
                  {trend.label}
                </Badge>
              </div>
              <div className="text-right">
                <p className="text-lg font-semibold leading-tight tabular-nums">{formatB3Price(quote.price)}</p>
                <p className={`text-xs font-medium tabular-nums ${variationTone(quote.variationPct)}`}>
                  {formatB3Variation(quote.variationPct)}
                </p>
              </div>
            </div>

            {hasRange && (
              <div>
                <div className="relative h-4">
                  <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-secondary" />
                  <div
                    className="absolute left-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-gradient-to-r from-destructive/50 via-muted-foreground/30 to-success/60"
                    style={{ width: `${markerPct}%` }}
                  />
                  <span
                    aria-hidden="true"
                    className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-foreground shadow-sm"
                    style={{ left: `${markerPct}%` }}
                  />
                </div>
                <div className="flex justify-between text-[10px] tabular-nums text-muted-foreground">
                  <span>Mín. {formatB3Price(quote.low as number)}</span>
                  <span className="text-[10px] uppercase tracking-wide">faixa do dia</span>
                  <span>Máx. {formatB3Price(quote.high as number)}</span>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${fresh ? 'animate-pulse bg-success' : 'bg-muted-foreground/60'}`}
                />
                {fresh ? 'bridge ativo' : 'bridge sem atualizar'}
              </span>
              <span className="text-[11px] text-muted-foreground">· {trend.detail}</span>
            </div>
          </article>
        );
      })}
    </div>
  </section>
);

const NEWS_PREVIEW = 6;

/** Manchetes de mercado/B3 de fontes públicas via RSS (somente leitura). */
export const B3NewsFeed = ({ enabled }: { enabled: boolean }) => {
  const [showAll, setShowAll] = useState(false);
  const newsQuery = useQuery({
    queryKey: ['b3-market-news'],
    queryFn: fetchB3News,
    enabled,
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
    retry: 1,
  });

  const news = newsQuery.data?.items ?? [];
  const visibleNews = showAll ? news : news.slice(0, NEWS_PREVIEW);

  return (
    <section aria-label="Notícias relevantes do mercado" className="rounded-lg border border-border bg-card/40 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Newspaper aria-hidden="true" className="h-4 w-4 text-primary" />
          <h3 className="text-sm font-semibold">Notícias relevantes</h3>
          <Badge variant="outline" className="text-[10px] font-normal">
            Fontes públicas · RSS
          </Badge>
        </div>
        <span className="text-[11px] text-muted-foreground">
          {news.length > 0 ? `${news.length} manchetes · ` : ''}Atualiza a cada 5 min
        </span>
      </div>

      {!enabled ? (
        <p className="text-xs text-muted-foreground">Abra o painel da B3 para carregar as notícias.</p>
      ) : newsQuery.isLoading ? (
        <p className="text-xs text-muted-foreground">Carregando manchetes de mercado…</p>
      ) : newsQuery.error ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-destructive">
          <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Não foi possível carregar as notícias agora.</span>
          <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => void newsQuery.refetch()}>
            Tentar novamente
          </Button>
        </div>
      ) : news.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nenhuma notícia de mercado relevante encontrada nas fontes agora.</p>
      ) : (
        <>
          <ul className="grid gap-x-2 md:grid-cols-2">
            {visibleNews.map((item) => (
              <li key={item.url}>
                <a
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="group flex items-start gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-secondary/50"
                >
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary/60" aria-hidden="true" />
                  <span className="min-w-0">
                    <span className="block text-xs font-medium leading-snug text-foreground group-hover:text-primary group-hover:underline">
                      {item.title}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                      <span className="font-medium text-foreground/70">{item.source}</span>
                      {item.publishedAt ? <span>· {brtDateTime(item.publishedAt)}</span> : null}
                      <ExternalLink aria-hidden="true" className="h-2.5 w-2.5 opacity-60" />
                    </span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
          {news.length > NEWS_PREVIEW && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-1 h-7 px-2 text-xs text-muted-foreground"
              onClick={() => setShowAll((current) => !current)}
            >
              {showAll ? 'Mostrar menos' : `Ver todas as ${news.length} manchetes`}
              <ChevronDown
                aria-hidden="true"
                className={`ml-1 h-3.5 w-3.5 transition-transform ${showAll ? 'rotate-180' : ''}`}
              />
            </Button>
          )}
        </>
      )}

      <p className="mt-2 border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
        Manchetes de veículos públicos (InfoMoney, Bora Investir/B3, Money Times, UOL, Folha, G1); abra a matéria
        para confirmar. Tendência calculada da cotação do dia; nenhuma das duas é recomendação de operação.
      </p>
    </section>
  );
};

/** Wrapper de compatibilidade: tendência + notícias empilhadas. */
export const B3TrendNews = ({ quotes, winSymbol, wdoSymbol, enabled, nowMs }: Props) => (
  <div className="space-y-3">
    <B3TrendCards quotes={quotes} winSymbol={winSymbol} wdoSymbol={wdoSymbol} nowMs={nowMs} />
    <B3NewsFeed enabled={enabled} />
  </div>
);
