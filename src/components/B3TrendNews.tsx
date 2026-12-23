import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ExternalLink, Minus, Newspaper, TrendingDown, TrendingUp } from 'lucide-react';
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
  alta: 'border-success/50 text-success',
  baixa: 'border-destructive/50 text-destructive',
  lateral: 'border-border text-muted-foreground',
};

const TrendIcon = ({ bias }: { bias: B3TrendBias }) => {
  const className = 'h-3.5 w-3.5';
  if (bias === 'alta') return <TrendingUp aria-hidden="true" className={className} />;
  if (bias === 'baixa') return <TrendingDown aria-hidden="true" className={className} />;
  return <Minus aria-hidden="true" className={className} />;
};

/**
 * Tendência intradiária (calculada da cotação RTD) e manchetes de mercado/B3
 * de fontes públicas via RSS. Só exibição: nada aqui envia ordem nem é
 * recomendação de investimento.
 */
export const B3TrendNews = ({ quotes, winSymbol, wdoSymbol, enabled, nowMs }: Props) => {
  const newsQuery = useQuery({
    queryKey: ['b3-market-news'],
    queryFn: fetchB3News,
    enabled,
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
    retry: 1,
  });

  const news = newsQuery.data?.items ?? [];

  return (
    <section aria-label="Tendência e notícias do mercado" className="space-y-3 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-center gap-2">
          <TrendingUp aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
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
              <article key={asset} className="rounded-md border border-border p-3 text-xs text-muted-foreground">
                <p className="mb-1 text-sm font-medium text-foreground">
                  {info.name} <span className="font-normal text-muted-foreground">{symbol ?? ''}</span>
                </p>
                Sem cotação RTD do Profit Pro para calcular a tendência agora.
              </article>
            );
          }
          const fresh = quoteFreshnessLabel(quote.updatedAt, nowMs) === 'bridge ativo';
          return (
            <article key={asset} className="space-y-1.5 rounded-md border border-border p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm">
                  <span className="font-medium">{info.name}</span>{' '}
                  <span className="text-muted-foreground">{quote.symbol}</span>
                </p>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {formatB3Price(quote.price)}{' '}
                  <span
                    className={
                      quote.variationPct == null || quote.variationPct === 0
                        ? ''
                        : quote.variationPct > 0
                          ? 'text-success'
                          : 'text-destructive'
                    }
                  >
                    {formatB3Variation(quote.variationPct)}
                  </span>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className={`gap-1 ${BIAS_TONE[trend.bias]}`}>
                  <TrendIcon bias={trend.bias} />
                  {trend.label}
                </Badge>
                <span className="text-[11px] text-muted-foreground">
                  {fresh ? 'bridge ativo' : 'bridge sem atualizar'}
                </span>
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">{trend.detail}</p>
            </article>
          );
        })}
      </div>

      <div className="space-y-2 border-t border-border pt-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-center gap-2">
            <Newspaper aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
            <h3 className="text-sm font-semibold">Notícias relevantes</h3>
            <Badge variant="outline" className="text-[10px] font-normal">
              Fontes públicas · RSS
            </Badge>
          </div>
          <span className="text-[11px] text-muted-foreground">Atualiza a cada 5 min</span>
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
          <ul className="space-y-2">
            {news.map((item) => (
              <li key={item.url} className="text-xs leading-snug">
                <a
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-start gap-1 font-medium text-foreground hover:text-primary hover:underline"
                >
                  <span>{item.title}</span>
                  <ExternalLink aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" />
                </a>
                <p className="text-[11px] text-muted-foreground">
                  {item.source}
                  {item.publishedAt ? ` · ${brtDateTime(item.publishedAt)}` : ''}
                </p>
              </li>
            ))}
          </ul>
        )}

        <p className="text-[11px] text-muted-foreground">
          Manchetes de veículos públicos (InfoMoney, Bora Investir/B3, Money Times, UOL, Folha, G1); abra a matéria
          para confirmar. Tendência calculada da cotação do dia; nenhuma das duas é recomendação de operação.
        </p>
      </div>
    </section>
  );
};
