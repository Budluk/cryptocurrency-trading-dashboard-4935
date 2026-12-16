import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { B3_ASSETS, activeContract, tradingViewSymbol, type B3Asset } from '@/lib/b3Contracts';
import { TradingViewWidget } from '@/lib/tradingViewWidget';
import { ExternalLink } from 'lucide-react';

const INTERVALS = [
  { value: '1', label: '1 min' },
  { value: '5', label: '5 min' },
  { value: '15', label: '15 min' },
  { value: '60', label: '1 h' },
] as const;

type Interval = (typeof INTERVALS)[number]['value'];

/** Link público do símbolo no TradingView (o widget não expõe a URL). */
const symbolUrl = (symbol: string) =>
  `https://www.tradingview.com/symbols/${symbol.replace(':', '-').replace('!', '%21')}/`;

/**
 * Gráficos intradiários de WIN e WDO no contrato vigente.
 * Só exibição: nenhuma leitura daqui alimenta sinal, risco ou ordem.
 */
export const B3LiveCharts = () => {
  const [interval, setInterval] = useState<Interval>('5');
  // O painel mora dentro de um <details> fechado; o widget só carrega quando fica visível.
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

  return (
    <section ref={host} aria-label="Gráficos ao vivo de mini índice e mini dólar" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Gráficos ao vivo</h3>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">TradingView</Badge>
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
      <div className="grid gap-4 sm:grid-cols-2">
        {(['WIN', 'WDO'] as const).map((asset: B3Asset) => {
          const info = B3_ASSETS[asset];
          const contract = activeContract(asset, now);
          const symbol = tradingViewSymbol(asset, now);
          return (
            <div key={asset} className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm">
                  <span className="font-medium">{info.name}</span>{' '}
                  <span className="text-muted-foreground">{contract ?? 'contrato contínuo'}</span>
                </p>
                <a
                  href={symbolUrl(symbol)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary"
                  aria-label={`Abrir ${info.name} no TradingView`}
                >
                  Abrir no TradingView
                  <ExternalLink aria-hidden="true" className="h-3 w-3" />
                </a>
              </div>
              <div
                className="overflow-hidden rounded-lg border border-border bg-background"
                style={{ height: 300 }}
              >
                {!visible ? (
                  <p className="p-4 text-xs text-muted-foreground">Abra o painel da B3 para carregar o gráfico.</p>
                ) : TradingViewWidget ? (
                  <TradingViewWidget
                    key={`${asset}-${interval}`}
                    symbol={symbol}
                    theme="Dark"
                    locale="pt_BR"
                    timezone="America/Sao_Paulo"
                    autosize
                    interval={interval}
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
      <p className="text-xs text-muted-foreground">
        Candles e cotação vêm do widget do TradingView e podem ter atraso do provedor. O preço dos sinais é o do alerta recebido, não o do gráfico; nada aqui envia ordem.
      </p>
    </section>
  );
};
