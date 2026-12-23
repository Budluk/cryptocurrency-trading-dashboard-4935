import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { B3CandlestickChart } from '@/components/B3CandlestickChart';
import { B3TrendNews } from '@/components/B3TrendNews';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { B3_ASSETS, activeContract, tradingViewSymbol, type B3Asset } from '@/lib/b3Contracts';
import {
  aggregateB3Candles,
  brtTime,
  fetchB3Candles,
  fetchB3Quotes,
  formatB3Price,
  formatB3Variation,
  quoteFreshnessLabel,
  type B3Candle,
  type B3ChartInterval,
  type B3Quote,
} from '@/lib/b3MarketData';
import { TradingViewWidget } from '@/lib/tradingViewWidget';
import { AlertTriangle, ExternalLink } from 'lucide-react';

const INTERVALS: { value: B3ChartInterval; label: string }[] = [
  { value: 1, label: '1 min' },
  { value: 5, label: '5 min' },
  { value: 15, label: '15 min' },
  { value: 60, label: '1 h' },
];

/** Quantos candles agregados exibir no gráfico (os mais recentes). */
const MAX_CHART_CANDLES = 180;
/** Janela de busca dos candles de 1 min (cobre ~5 pregões; limite de 5000 linhas). */
const CANDLE_WINDOW_MS = 5 * 24 * 60 * 60 * 1000;
const CANDLE_FETCH_LIMIT = 5000;

type ChartSource = 'profit' | 'tradingview';

/** Link público do símbolo no TradingView (o widget não expõe a URL). */
const symbolUrl = (symbol: string) =>
  `https://www.tradingview.com/symbols/${symbol.replace(':', '-').replace('!', '%21')}/`;

const QuoteSummary = ({ quote, nowMs }: { quote?: B3Quote; nowMs: number }) => {
  if (!quote) {
    return (
      <p className="text-xs text-muted-foreground">
        Sem cotação do Profit Pro para este contrato. Inicie o bridge local com o Profit Pro aberto e o RTD
        ativo.
      </p>
    );
  }
  const variation = quote.variationPct;
  const tone =
    variation == null || variation === 0
      ? 'text-muted-foreground'
      : variation > 0
        ? 'text-success'
        : 'text-destructive';
  const freshness = quoteFreshnessLabel(quote.updatedAt, nowMs);
  const bridgeActive = freshness === 'bridge ativo';
  const meta: { label: string; value: string }[] = [
    { label: 'Abertura', value: quote.open != null ? formatB3Price(quote.open) : '—' },
    { label: 'Máx.', value: quote.high != null ? formatB3Price(quote.high) : '—' },
    { label: 'Mín.', value: quote.low != null ? formatB3Price(quote.low) : '—' },
    { label: 'Fech. ant.', value: quote.prevClose != null ? formatB3Price(quote.prevClose) : '—' },
    { label: 'Negócios', value: quote.trades != null ? quote.trades.toLocaleString('pt-BR') : '—' },
  ];
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-xl font-semibold tabular-nums">{formatB3Price(quote.price)}</span>
        <span className={`text-xs font-medium tabular-nums ${tone}`}>
          {formatB3Variation(quote.variationPct)}
        </span>
        <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${bridgeActive ? 'bg-success' : 'bg-muted-foreground/60'}`}
          />
          Profit Pro RTD · {freshness}
        </span>
      </div>
      <dl className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
        {meta.map((item) => (
          <div key={item.label}>
            <dt className="inline">{item.label} </dt>
            <dd className="inline text-foreground/80">{item.value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-[11px] text-muted-foreground tabular-nums">
        Último negócio às {brtTime(quote.quoteTime)} (BRT) · gravado pelo bridge às {brtTime(quote.updatedAt)}
      </p>
    </div>
  );
};

const ChartPlaceholder = ({ children }: { children: ReactNode }) => (
  <div className="flex min-h-[288px] items-center justify-center p-4 text-center text-xs text-muted-foreground">
    <div className="max-w-sm space-y-2">{children}</div>
  </div>
);

/**
 * Gráficos intradiários de WIN e WDO no contrato vigente.
 * Padrão: candles reais de 1 min do Profit Pro (bridge RTD -> Supabase).
 * Alternativa: widget do TradingView. Só exibição; nada aqui envia ordem.
 */
export const B3LiveCharts = () => {
  const [interval, setInterval] = useState<B3ChartInterval>(5);
  const [source, setSource] = useState<ChartSource>('profit');
  // O painel mora dentro de um <details> fechado; os dados só carregam quando fica visível.
  const [visible, setVisible] = useState(false);
  const host = useRef<HTMLElement>(null);
  const [now] = useState(() => new Date());

  useEffect(() => {
    const element = host.current;
    if (!element || visible) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);

  const winSymbol = activeContract('WIN', now);
  const wdoSymbol = activeContract('WDO', now);
  const sinceIso = useMemo(() => new Date(now.getTime() - CANDLE_WINDOW_MS).toISOString(), [now]);

  const quotesQuery = useQuery({
    queryKey: ['b3-profit-quotes'],
    queryFn: fetchB3Quotes,
    enabled: visible,
    staleTime: 4_000,
    refetchInterval: 10_000,
    retry: 1,
  });

  const winCandlesQuery = useQuery({
    queryKey: ['b3-profit-candles-1m', winSymbol, sinceIso],
    queryFn: () => fetchB3Candles(winSymbol ?? '', sinceIso, CANDLE_FETCH_LIMIT),
    enabled: visible && source === 'profit' && winSymbol != null,
    staleTime: 5_000,
    refetchInterval: 15_000,
    retry: 1,
  });

  const wdoCandlesQuery = useQuery({
    queryKey: ['b3-profit-candles-1m', wdoSymbol, sinceIso],
    queryFn: () => fetchB3Candles(wdoSymbol ?? '', sinceIso, CANDLE_FETCH_LIMIT),
    enabled: visible && source === 'profit' && wdoSymbol != null,
    staleTime: 5_000,
    refetchInterval: 15_000,
    retry: 1,
  });

  const allQuotes = quotesQuery.data ?? [];
  const winCandleRows = winCandlesQuery.data;
  const wdoCandleRows = wdoCandlesQuery.data;
  const chartCandles = useMemo(() => {
    const build = (rows: B3Candle[] | undefined) =>
      aggregateB3Candles(rows ?? [], interval).slice(-MAX_CHART_CANDLES);
    return { WIN: build(winCandleRows), WDO: build(wdoCandleRows) };
  }, [winCandleRows, wdoCandleRows, interval]);

  const intervalLabel = INTERVALS.find((option) => option.value === interval)?.label ?? `${interval} min`;
  const nowMs = Date.now();

  const refreshCandles = () => {
    void winCandlesQuery.refetch();
    void wdoCandlesQuery.refetch();
  };

  return (
    <section ref={host} aria-label="Gráficos ao vivo de mini índice e mini dólar" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold">Gráficos ao vivo</h3>
          <Badge variant="outline">{source === 'profit' ? 'Profit Pro · RTD' : 'TradingView'}</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Fonte dos gráficos" className="flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant={source === 'profit' ? 'secondary' : 'ghost'}
              className="h-7 px-2 text-xs"
              aria-pressed={source === 'profit'}
              onClick={() => setSource('profit')}
            >
              Profit Pro
            </Button>
            <Button
              type="button"
              size="sm"
              variant={source === 'tradingview' ? 'secondary' : 'ghost'}
              className="h-7 px-2 text-xs"
              aria-pressed={source === 'tradingview'}
              onClick={() => setSource('tradingview')}
            >
              TradingView
            </Button>
          </div>
          <div role="group" aria-label="Período dos gráficos" className="flex items-center gap-1">
            {INTERVALS.map((option) => (
              <Button
                key={option.value}
                type="button"
                size="sm"
                variant={interval === option.value ? 'secondary' : 'ghost'}
                className="h-7 px-2 text-xs"
                aria-pressed={interval === option.value}
                aria-label={`Período ${option.label}`}
                onClick={() => setInterval(option.value)}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </div>
      </div>

      <B3TrendNews quotes={allQuotes} winSymbol={winSymbol} wdoSymbol={wdoSymbol} enabled={visible} nowMs={nowMs} />

      {source === 'profit' ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {(['WIN', 'WDO'] as const).map((asset: B3Asset) => {
            const info = B3_ASSETS[asset];
            const symbol = asset === 'WIN' ? winSymbol : wdoSymbol;
            const tvSymbol = tradingViewSymbol(asset, now);
            const query = asset === 'WIN' ? winCandlesQuery : wdoCandlesQuery;
            const quote = symbol ? allQuotes.find((item) => item.symbol === symbol) : undefined;
            const candles = chartCandles[asset];
            return (
              <article key={asset} className="space-y-2 rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm">
                    <span className="font-medium">{info.name}</span>{' '}
                    <span className="text-muted-foreground">{symbol ?? 'contrato contínuo'}</span>
                  </p>
                  <a
                    href={symbolUrl(tvSymbol)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary"
                    aria-label={`Abrir ${info.name} no TradingView`}
                  >
                    Abrir no TradingView
                    <ExternalLink aria-hidden="true" className="h-3 w-3" />
                  </a>
                </div>
                <QuoteSummary quote={quote} nowMs={nowMs} />
                <div className="overflow-hidden rounded-md border border-border bg-background">
                  {!visible ? (
                    <ChartPlaceholder>Abra o painel da B3 para carregar o gráfico.</ChartPlaceholder>
                  ) : query.isLoading ? (
                    <ChartPlaceholder>Carregando candles do Profit Pro…</ChartPlaceholder>
                  ) : query.error ? (
                    <ChartPlaceholder>
                      <p className="flex items-center justify-center gap-1.5 text-destructive">
                        <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
                        Não foi possível ler os candles do Profit Pro.
                      </p>
                      <p>
                        Confira se o bridge local já gravou em <code>b3_candles_1m</code> e se o login é
                        administrador.
                      </p>
                      <Button type="button" size="sm" variant="outline" className="h-7" onClick={refreshCandles}>
                        Tentar novamente
                      </Button>
                    </ChartPlaceholder>
                  ) : candles.length === 0 ? (
                    <ChartPlaceholder>
                      <p>Sem candles de 1 min do Profit Pro para {symbol ?? info.name} ainda.</p>
                      <p>
                        O histórico começa quando o bridge local (<code>tools/profit-rtd-bridge</code>) roda
                        durante o pregão com o Profit Pro aberto e o RTD ativo.
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7"
                        onClick={() => setSource('tradingview')}
                      >
                        Usar TradingView
                      </Button>
                    </ChartPlaceholder>
                  ) : (
                    <B3CandlestickChart
                      candles={candles}
                      label={`${info.name} ${symbol ?? ''} (${intervalLabel})`}
                    />
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {candles.length > 0
                    ? `Candles de 1 min agregados em ${intervalLabel} (últimos ${candles.length}); barras inferiores = negócios por candle (variação do acumulado).`
                    : `Candles de 1 min do Profit Pro, agregados em ${intervalLabel}.`}
                </p>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {(['WIN', 'WDO'] as const).map((asset: B3Asset) => {
            const info = B3_ASSETS[asset];
            const symbol = asset === 'WIN' ? winSymbol : wdoSymbol;
            const tvSymbol = tradingViewSymbol(asset, now);
            return (
              <div key={asset} className="space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm">
                    <span className="font-medium">{info.name}</span>{' '}
                    <span className="text-muted-foreground">{symbol ?? 'contrato contínuo'}</span>
                  </p>
                  <a
                    href={symbolUrl(tvSymbol)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary"
                    aria-label={`Abrir ${info.name} no TradingView`}
                  >
                    Abrir no TradingView
                    <ExternalLink aria-hidden="true" className="h-3 w-3" />
                  </a>
                </div>
                <QuoteSummary quote={symbol ? allQuotes.find((item) => item.symbol === symbol) : undefined} nowMs={nowMs} />
                <div
                  className="overflow-hidden rounded-lg border border-border bg-background"
                  style={{ height: 300 }}
                >
                  {!visible ? (
                    <p className="p-4 text-xs text-muted-foreground">Abra o painel da B3 para carregar o gráfico.</p>
                  ) : TradingViewWidget ? (
                    <TradingViewWidget
                      key={`${asset}-${interval}`}
                      symbol={tvSymbol}
                      theme="Dark"
                      locale="pt_BR"
                      timezone="America/Sao_Paulo"
                      autosize
                      interval={String(interval)}
                      container_id={`tv_b3_${asset}_${interval}`}
                      allow_symbol_change={false}
                      hide_side_toolbar={true}
                      withdateranges={false}
                      hide_legend={false}
                      enable_publishing={false}
                      save_image={false}
                      toolbar_bg="#1a1a2e"
                    />
                  ) : (
                    <p className="p-4 text-xs text-muted-foreground">
                      Gráfico indisponível neste ambiente. Use o link “Abrir no TradingView” acima.
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        {source === 'profit'
          ? 'Cotação e candles de 1 min vêm do Profit Pro na sua máquina via RTD (bridge local tools/profit-rtd-bridge); o TradingView fica como alternativa. O histórico de candles começa quando o bridge roda. O preço dos sinais é o do alerta recebido, não o do gráfico; nada aqui envia ordem.'
          : 'Candles e cotação vêm do widget do TradingView e podem ter atraso do provedor. O preço dos sinais é o do alerta recebido, não o do gráfico; nada aqui envia ordem.'}
      </p>
    </section>
  );
};
