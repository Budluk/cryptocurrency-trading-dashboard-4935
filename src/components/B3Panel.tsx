import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { supabase } from '@/integrations/supabase/client';
import { B3_ASSETS, B3Asset, activeContract, isB3SessionOpen, pointsAndValue, latestB3PreEntry } from '@/lib/b3Contracts';
import { ArrowUpRight, ArrowDownRight } from 'lucide-react';

type Row = { symbol: string; side: string; price: number; confidence: number; stop_loss: number | null; take_profit: number | null; created_at: string; executed: boolean };

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const time = (s: string) => new Date(s).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export const B3Panel = () => {
  const open = isB3SessionOpen();
  const { data = [], isLoading, error } = useQuery({
    queryKey: ['b3-panel-signals'],
    queryFn: async () => {
      const { data, error } = await supabase.from('b3_signals')
        .select('symbol, side, price, confidence, stop_loss, take_profit, created_at, executed')
        .order('created_at', { ascending: false }).limit(20);
      if (error) throw error;
      return (data ?? []) as Row[];
    },
    refetchInterval: 15000,
  });

  const card = (asset: B3Asset) => {
    const info = B3_ASSETS[asset];
    const last = latestB3PreEntry(data, asset);
    const sl = last?.stop_loss != null ? pointsAndValue(asset, last.price, last.stop_loss) : null;
    const tp = last?.take_profit != null ? pointsAndValue(asset, last.price, last.take_profit) : null;
    return (
      <div key={asset} aria-label={`Sinal pré-entrada ${info.name}`} className="rounded-lg border border-border p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-sm text-muted-foreground">{info.name}</p>
            <p className="text-lg font-semibold">{activeContract(asset) ?? '—'}</p>
          </div>
          <Badge variant="outline" className="shrink-0">Sem execução</Badge>
        </div>
        <div role="status" aria-live="polite" className="space-y-1 border-y border-border py-3">
          <p className="text-xs text-muted-foreground">Último sinal pré-entrada</p>
          {last ? (
            <p className={`flex items-center gap-2 text-xl font-semibold ${last.side === 'BUY' ? 'text-success' : 'text-destructive'}`}>
              {last.side === 'BUY' ? <ArrowUpRight aria-hidden="true" className="h-6 w-6 shrink-0" /> : <ArrowDownRight aria-hidden="true" className="h-6 w-6 shrink-0" />}
              {last.side === 'BUY' ? 'Compra' : 'Venda'}
            </p>
          ) : <p className="text-sm text-muted-foreground">{isLoading ? 'Carregando…' : error ? 'Sinais indisponíveis' : 'Aguardando sinal'}</p>}
        </div>
        {last ? (
          <dl className="grid grid-cols-2 gap-2 text-sm tabular-nums">
            <dt className="text-muted-foreground">Entrada prevista</dt><dd className="text-right">{last.price.toLocaleString('pt-BR')}</dd>
            <dt className="text-muted-foreground">Confiança</dt><dd className="text-right">{last.confidence}%</dd>
            <dt className="text-muted-foreground">Stop</dt><dd className="text-right">{sl ? `${sl.points.toLocaleString('pt-BR')} pts · ${brl(sl.brl)}` : '—'}</dd>
            <dt className="text-muted-foreground">Alvo</dt><dd className="text-right">{tp ? `${tp.points.toLocaleString('pt-BR')} pts · ${brl(tp.brl)}` : '—'}</dd>
            <dt className="text-muted-foreground">Recebido</dt><dd className="text-right">{time(last.created_at)}</dd>
          </dl>
        ) : null}
        <p className="text-xs text-muted-foreground">1 ponto = {brl(info.pointValue)} por contrato</p>
      </div>
    );
  };

  return (
    <Card aria-label="Mini índice e mini dólar" className="workspace-card">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="text-lg">Mini índice e mini dólar</CardTitle>
        <Badge variant="outline">{open ? 'Pregão aberto' : 'Pregão fechado'} · 09:00–17:50</Badge>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">{card('WIN')}{card('WDO')}</div>
        {isLoading && <p className="text-sm text-muted-foreground">Carregando sinais…</p>}
        {error && <p className="text-sm text-destructive">Não foi possível carregar os sinais. Entre com uma conta de administrador.</p>}
        {data.length > 0 && (
          <div>
            <h3 className="mb-2 text-sm font-semibold">Histórico de sinais</h3>
            <ul className="divide-y divide-border text-sm tabular-nums">
              {data.map((r, i) => (
                <li key={i} className="flex flex-wrap justify-between gap-2 py-2">
                  <span>{r.symbol} · {r.side === 'BUY' ? 'Compra' : 'Venda'}</span>
                  <span className="text-muted-foreground">{r.price.toLocaleString('pt-BR')} · {r.confidence}% · {time(r.created_at)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">Como enviar sinais do TradingView</summary>
          <div className="mt-3 space-y-2 text-muted-foreground">
            <p>Crie o alerta na condição de compra ou venda, antes da ordem, no gráfico de 1 minuto com confirmação no de 5 minutos. Não use alertas de execução de ordens.</p>
            {(['WIN', 'WDO'] as const).map((asset) => (
              <div key={asset} className="space-y-1">
                <p className="font-medium text-foreground">{B3_ASSETS[asset].name} · Compra</p>
                <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">{JSON.stringify({ market: 'B3', symbol: activeContract(asset), action: 'buy', price: '{{close}}', confidence: 80 }).replace('"{{close}}"', '{{close}}')}</pre>
              </div>
            ))}
            <p>Para venda, troque a ação para "sell". Envie pelo intermediário seguro; não inclua chaves ou senhas no alerta.</p>
            <p>Só entram sinais com confiança de 80% ou mais, durante o pregão e com o contrato vigente. Cada alerta precisa ir assinado com a chave secreta da B3. Nenhuma ordem é enviada à corretora: são apenas sinais.</p>
          </div>
        </details>
      </CardContent>
    </Card>
  );
};
