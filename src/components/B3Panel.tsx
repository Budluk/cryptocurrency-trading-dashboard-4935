import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { supabase } from '@/integrations/supabase/client';
import { B3_ASSETS, B3Asset, activeContract, assetOf, isB3SessionOpen, pointsAndValue } from '@/lib/b3Contracts';

type Row = { symbol: string; side: string; price: number; confidence: number; stop_loss: number | null; take_profit: number | null; created_at: string };

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const time = (s: string) => new Date(s).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export const B3Panel = () => {
  const open = isB3SessionOpen();
  const { data = [], isLoading, error } = useQuery({
    queryKey: ['b3-panel-signals'],
    queryFn: async () => {
      const { data, error } = await supabase.from('b3_signals')
        .select('symbol, side, price, confidence, stop_loss, take_profit, created_at')
        .order('created_at', { ascending: false }).limit(20);
      if (error) throw error;
      return (data ?? []) as Row[];
    },
    refetchInterval: 15000,
  });

  const card = (asset: B3Asset) => {
    const info = B3_ASSETS[asset];
    const last = data.find((r) => assetOf(r.symbol) === asset);
    const sl = last?.stop_loss != null ? pointsAndValue(asset, last.price, last.stop_loss) : null;
    const tp = last?.take_profit != null ? pointsAndValue(asset, last.price, last.take_profit) : null;
    return (
      <div key={asset} className="rounded-lg border border-border p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-sm text-muted-foreground">{info.name}</p>
            <p className="text-lg font-semibold">{activeContract(asset) ?? '—'}</p>
          </div>
          {last && <Badge className={last.side === 'BUY' ? 'bg-success text-background' : 'bg-destructive text-background'}>{last.side === 'BUY' ? 'Compra' : 'Venda'}</Badge>}
        </div>
        {last ? (
          <dl className="grid grid-cols-2 gap-2 text-sm tabular-nums">
            <dt className="text-muted-foreground">Preço</dt><dd className="text-right">{last.price.toLocaleString('pt-BR')}</dd>
            <dt className="text-muted-foreground">Confiança</dt><dd className="text-right">{last.confidence}%</dd>
            <dt className="text-muted-foreground">Stop</dt><dd className="text-right">{sl ? `${sl.points.toLocaleString('pt-BR')} pts · ${brl(sl.brl)}` : '—'}</dd>
            <dt className="text-muted-foreground">Alvo</dt><dd className="text-right">{tp ? `${tp.points.toLocaleString('pt-BR')} pts · ${brl(tp.brl)}` : '—'}</dd>
            <dt className="text-muted-foreground">Recebido</dt><dd className="text-right">{time(last.created_at)}</dd>
          </dl>
        ) : <p className="text-sm text-muted-foreground">Sem sinal ainda.</p>}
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
                <li key={i} className="flex justify-between gap-2 py-2">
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
            <p>Use o gráfico de 1 minuto para entrada, confirme no de 5 minutos, e mande o alerta com este conteúdo:</p>
            <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">{`{"market":"B3","symbol":"${activeContract('WIN') ?? 'WINF27'}","action":"{{strategy.order.action}}","price":{{close}},"confidence":80}`}</pre>
            <p>Só entram sinais com confiança de 80% ou mais, durante o pregão e com o contrato vigente. Cada alerta precisa ir assinado com a chave secreta da B3. Nenhuma ordem é enviada à corretora: são apenas sinais.</p>
          </div>
        </details>
      </CardContent>
    </Card>
  );
};
