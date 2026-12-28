import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { B3CandlestickChart } from '@/components/B3CandlestickChart';
import { B3NewsFeed, B3TrendCards } from '@/components/B3TrendNews';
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
import {
  b3TabHidden, playB3Beep, readB3NotifyOn, readB3SoundOn, showB3BrowserNotification,
} from '@/lib/b3Alerts';
import { AlertTriangle, BarChart3, ExternalLink, RefreshCw, WifiOff } from 'lucide-react';

/** Acima de 90 s o bridge é considerado atrasado; acima de 2 min, offline (alerta). */
const BRIDGE_STALE_MS = 90_000;
const BRIDGE_OFFLINE_MS = 2 * 60_000;

type BridgeStatus = 'ativo' | 'atrasado' | 'offline' | 'sem-dados' | 'carregando';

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
const CHART_HEIGHT = 340;

type ChartSource = 'profit' | 'tradingview';

/** Link público do símbolo no TradingView (o widget não expõe a URL). */
const symbolUrl = (symbol: string) =>
  `https://www.tradingview.com/symbols/${symbol.replace(':', '-').replace('!', '%21')}/`;

const segmentedButton = (active: boolean) =>
  `h-7 rounded-md px-2.5 text-xs ${
    active
      ? 'bg-background text-foreground shadow-sm hover:bg-background'
      : 'text-muted-foreground hover:bg-secondary/70 hover:text-foreground'
  }`;

const variationPill = (variation: number | null | undefined) =>
  variation == null || variation === 0
    ? 'border-border bg-secondary/60 text-muted-foreground'
    : variation > 0
      ? 'border-success/40 bg-success/10 text-success'
      : 'border-destructive/40 bg-destructive/10 text-destructive';

const QuoteSummary = ({ quote, nowMs }: { quote?: B3Quote; nowMs: number }) => {
  if (!quote) {
    return (
      <p className="text-xs text-muted-foreground">
        Sem cotação do Profit Pro para este contrato. Inicie o bridge local com o Profit Pro aberto e o RTD
        ativo.
      </p>
    );
  }
  const freshness = quoteFreshnessLabel(quote.updatedAt, nowMs);
  const bridgeActive = freshness === 'bridge ativo';
  const bridgeOffline = !bridgeActive && quote.updatedAt != null
    && nowMs - Date.parse(quote.updatedAt) > BRIDGE_OFFLINE_MS;
  const meta: { label: string; value: string }[] = [
    { label: 'Abertura', value: quote.open != null ? formatB3Price(quote.open) : '—' },
    { label: 'Máx.', value: quote.high != null ? formatB3Price(quote.high) : '—' },
    { label: 'Mín.', value: quote.low != null ? formatB3Price(quote.low) : '—' },
    { label: 'Fech. ant.', value: quote.prevClose != null ? formatB3Price(quote.prevClose) : '—' },
    { label: 'Negócios', value: quote.trades != null ? quote.trades.toLocaleString('pt-BR') : '—' },
  ];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-1.5">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="text-2xl font-semibold leading-none tracking-tight tabular-nums">
            {formatB3Price(quote.price)}
          </span>
          <span
            className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-xs font-semibold tabular-nums ${variationPill(quote.variationPct)}`}
          >
            {formatB3Variation(quote.variationPct)}
          </span>
          {quote.bid != null && quote.ask != null && (
            <span className="text-[11px] tabular-nums text-muted-foreground">
              Compra {formatB3Price(quote.bid)} · Venda {formatB3Price(quote.ask)}
            </span>
          )}
        </div>
        <span className={`inline-flex items-center gap-1.5 text-[11px] ${bridgeOffline ? 'font-medium text-destructive' : bridgeActive ? 'text-muted-foreground' : 'text-warning'}`}>
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${bridgeActive ? 'animate-pulse bg-success' : bridgeOffline ? 'bg-destructive' : 'bg-warning'}`}
          />
          Profit Pro RTD · {bridgeOffline ? `bridge offline (${freshness})` : freshness}
        </span>
      </div>
      <dl className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
        {meta.map((item) => (
          <div key={item.label} className="rounded-md border border-border/60 bg-secondary/40 px-2 py-1">
            <dt className="text-[10px] uppercase tracking-wide text-muted-foreground">{item.label}</dt>
            <dd className="text-xs font-medium tabular-nums text-foreground/90">{item.value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-[11px] tabular-nums text-muted-foreground">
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
  // O relógio dos contratos fica fixo na montagem; o frescor do bridge usa um
  // relógio próprio atualizado a cada 15 s para o aviso aparecer sem recarregar.
  const [now] = useState(() => new Date());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const lastBridgeAlert = useRef<BridgeStatus | null>(null);

  useEffect(() => {
    // window.setInterval: `setInterval` local é o estado do intervalo do gráfico.
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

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

  const refreshCandles = () => {
    void winCandlesQuery.refetch();
    void wdoCandlesQuery.refetch();
  };

  // Monitoramento do bridge: usa o heartbeat gravado pelo bridge em b3_quotes.
  const latestBridgeUpdate = allQuotes
    .map((quote) => quote.updatedAt)
    .filter((value): value is string => Boolean(value) && Number.isFinite(Date.parse(value)))
    .sort()
    .pop() ?? null;
  const bridgeAgeMs = latestBridgeUpdate != null ? Math.max(0, nowMs - Date.parse(latestBridgeUpdate)) : null;
  const bridgeStatus: BridgeStatus = !visible || quotesQuery.isLoading
    ? 'carregando'
    : bridgeAgeMs == null
      ? 'sem-dados'
      : bridgeAgeMs <= BRIDGE_STALE_MS
        ? 'ativo'
        : bridgeAgeMs <= BRIDGE_OFFLINE_MS
          ? 'atrasado'
          : 'offline';

  // Bipe/notificação quando o bridge cai (>2 min sem heartbeat) ou volta.
  useEffect(() => {
    if (!visible || bridgeStatus === 'carregando') return;
    const previous = lastBridgeAlert.current;
    lastBridgeAlert.current = bridgeStatus;
    if (previous === null) return; // primeira leitura só mostra o aviso no painel
    if (bridgeStatus === 'offline' && previous !== 'offline') {
      if (readB3SoundOn()) playB3Beep('alert');
      if (readB3NotifyOn() && b3TabHidden()) {
        showB3BrowserNotification(
          'Bridge B3 sem atualizar',
          'O Profit Pro/bridge local está há mais de 2 min sem heartbeat. Cotações e candles podem estar atrasados.',
          'b3-bridge',
        );
      }
    } else if (bridgeStatus === 'ativo' && (previous === 'offline' || previous === 'atrasado')) {
      if (readB3SoundOn()) playB3Beep('signal');
    }
  }, [visible, bridgeStatus]);

  const bridgeOfflineMs = bridgeAgeMs != null ? bridgeAgeMs : null;
  const bridgeMinutes = bridgeOfflineMs != null ? Math.max(1, Math.round(bridgeOfflineMs / 60_000)) : null;
  const bridgeChecking = quotesQuery.isFetching || winCandlesQuery.isFetching || wdoCandlesQuery.isFetching;
  const testReconnect = () => {
    void quotesQuery.refetch();
    if (source === 'profit') refreshCandles();
  };

  return (
    <section ref={host} aria-label="Gráficos ao vivo de mini índice e mini dólar" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <BarChart3 aria-hidden="true" className="h-4 w-4 text-primary" />
          <h3 className="text-sm font-semibold">Gráficos ao vivo</h3>
          <Badge variant="outline" className="gap-1.5">
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${source === 'profit' ? 'animate-pulse bg-success' : 'bg-muted-foreground/60'}`}
            />
            {source === 'profit' ? 'Profit Pro · RTD' : 'TradingView'}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Fonte dos gráficos"
            className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-secondary/40 p-0.5"
          >
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={segmentedButton(source === 'profit')}
              aria-pressed={source === 'profit'}
              onClick={() => setSource('profit')}
            >
              Profit Pro
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={segmentedButton(source === 'tradingview')}
              aria-pressed={source === 'tradingview'}
              onClick={() => setSource('tradingview')}
            >
              TradingView
            </Button>
          </div>
          <div
            role="group"
            aria-label="Período dos gráficos"
            className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-secondary/40 p-0.5"
          >
            {INTERVALS.map((option) => (
              <Button
                key={option.value}
                type="button"
                size="sm"
                variant="ghost"
                className={segmentedButton(interval === option.value)}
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

      {source === 'profit' && (bridgeStatus === 'offline' || bridgeStatus === 'atrasado' || bridgeStatus === 'sem-dados') && (
        <div
          role="alert"
          aria-live="polite"
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-xs ${
            bridgeStatus === 'offline'
              ? 'border-destructive/40 bg-destructive/10 text-destructive'
              : 'border-warning/40 bg-warning/10 text-warning'
          }`}
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            {bridgeStatus === 'offline' ? (
              <WifiOff aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            )}
            <div className="space-y-0.5">
              <p className="font-medium">
                {bridgeStatus === 'offline'
                  ? `Bridge/Profit Pro sem atualizar há ${bridgeMinutes != null ? `${bridgeMinutes} min` : 'mais de 2 min'}`
                  : bridgeStatus === 'atrasado'
                    ? `Bridge/Profit Pro atrasado${bridgeMinutes != null ? ` (${bridgeMinutes} min sem heartbeat)` : ''}`
                    : 'Sem cotação do bridge para os contratos atuais'}
              </p>
              <p className="opacity-90">
                {bridgeStatus === 'sem-dados'
                  ? 'Nenhuma cotação recente do bridge chegou ainda. Siga o checklist para reconectar; o TradingView continua disponível como alternativa.'
                  : 'Cotações e candles podem estar desatualizados. Siga o checklist para reconectar; o aviso também pode chegar por Telegram/webhook se configurado no bridge.'}
              </p>
              <ol
                aria-label="Checklist para reconectar o bridge do Profit Pro"
                className="list-decimal space-y-0.5 pl-4 pt-0.5 opacity-90 marker:font-semibold"
              >
                <li>Abra o Profit Pro e faça login; deixe o RTD ativo no contrato vigente (WIN/WDO).</li>
                <li>
                  Rode <code className="rounded bg-background/50 px-1">tools\profit-rtd-bridge\build.cmd</code> uma vez e depois{' '}
                  <code className="rounded bg-background/50 px-1">run.cmd</code>; o bridge grava o heartbeat a cada ~30 s.
                </li>
                <li>Clique em <strong>Testar reconexão</strong> e aguarde até 30 s para o primeiro heartbeat aparecer.</li>
                <li>
                  Opcional: configure Telegram ou webhook no <code className="rounded bg-background/50 px-1">bridge.env</code> e rode{' '}
                  <code className="rounded bg-background/50 px-1">run.cmd --test-alert</code> para avisos com o painel fechado.
                </li>
              </ol>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 shrink-0"
            disabled={bridgeChecking}
            onClick={testReconnect}
            title="Testar reconexão com o bridge do Profit Pro"
          >
            <RefreshCw aria-hidden="true" className={`mr-1.5 h-3.5 w-3.5 ${bridgeChecking ? 'animate-spin' : ''}`} />
            {bridgeChecking ? 'Testando…' : 'Testar reconexão'}
          </Button>
        </div>
      )}

      <B3TrendCards quotes={allQuotes} winSymbol={winSymbol} wdoSymbol={wdoSymbol} nowMs={nowMs} />

      {source === 'profit' ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {(['WIN', 'WDO'] as const).map((asset: B3Asset) => {
            const info = B3_ASSETS[asset];
            const symbol = asset === 'WIN' ? winSymbol : wdoSymbol;
            const tvSymbol = tradingViewSymbol(asset, now);
            const query = asset === 'WIN' ? winCandlesQuery : wdoCandlesQuery;
            const quote = symbol ? allQuotes.find((item) => item.symbol === symbol) : undefined;
            const candles = chartCandles[asset];
            return (
              <article key={asset} className="overflow-hidden rounded-lg border border-border bg-card/40">
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-3">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-foreground/80">
                      {asset}
                    </span>
                    <p className="text-sm">
                      <span className="font-medium">{info.name}</span>{' '}
                      <span className="text-muted-foreground">{symbol ?? 'contrato contínuo'}</span>
                    </p>
                  </div>
                  <a
                    href={symbolUrl(tvSymbol)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary"
                    aria-label={`Abrir no TradingView (${info.name})`}
                  >
                    Abrir no TradingView
                    <ExternalLink aria-hidden="true" className="h-3 w-3" />
                  </a>
                </div>
                <div className="px-3 pb-3 pt-2.5">
                  <QuoteSummary quote={quote} nowMs={nowMs} />
                </div>
                <div
                  className="border-t border-border/60 bg-background/60"
                  style={{
                    backgroundImage:
                      'radial-gradient(ellipse at 50% 0%, hsl(var(--primary) / 0.06), transparent 62%)',
                  }}
                >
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
                      previousClose={quote?.prevClose}
                      height={CHART_HEIGHT}
                    />
                  )}
                </div>
                <p className="border-t border-border/60 px-3 py-2 text-[11px] text-muted-foreground">
                  {candles.length > 0
                    ? `Candles de 1 min agregados em ${intervalLabel} (últimos ${candles.length}); painel inferior = negócios por candle (variação do acumulado). Passe o mouse para ver OHLC.`
                    : `Candles de 1 min do Profit Pro, agregados em ${intervalLabel}.`}
                </p>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {(['WIN', 'WDO'] as const).map((asset: B3Asset) => {
            const info = B3_ASSETS[asset];
            const symbol = asset === 'WIN' ? winSymbol : wdoSymbol;
            const tvSymbol = tradingViewSymbol(asset, now);
            return (
              <article key={asset} className="overflow-hidden rounded-lg border border-border bg-card/40">
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-3">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-foreground/80">
                      {asset}
                    </span>
                    <p className="text-sm">
                      <span className="font-medium">{info.name}</span>{' '}
                      <span className="text-muted-foreground">{symbol ?? 'contrato contínuo'}</span>
                    </p>
                  </div>
                  <a
                    href={symbolUrl(tvSymbol)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary"
                    aria-label={`Abrir no TradingView (${info.name})`}
                  >
                    Abrir no TradingView
                    <ExternalLink aria-hidden="true" className="h-3 w-3" />
                  </a>
                </div>
                <div className="px-3 pb-3 pt-2.5">
                  <QuoteSummary
                    quote={symbol ? allQuotes.find((item) => item.symbol === symbol) : undefined}
                    nowMs={nowMs}
                  />
                </div>
                <div
                  className="border-t border-border/60 bg-background"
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
              </article>
            );
          })}
        </div>
      )}

      <B3NewsFeed enabled={visible} />

      <p className="text-xs text-muted-foreground">
        {source === 'profit'
          ? 'Cotação e candles de 1 min vêm do Profit Pro na sua máquina via RTD (bridge local tools/profit-rtd-bridge); o TradingView fica como alternativa. O histórico de candles começa quando o bridge roda. O preço dos sinais é o do alerta recebido, não o do gráfico; nada aqui envia ordem.'
          : 'Candles e cotação vêm do widget do TradingView e podem ter atraso do provedor. O preço dos sinais é o do alerta recebido, não o do gráfico; nada aqui envia ordem.'}
      </p>
    </section>
  );
};
