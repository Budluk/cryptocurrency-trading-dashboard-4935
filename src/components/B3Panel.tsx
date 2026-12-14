import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import {
  B3_ASSETS, B3Asset, activeContract, isB3SessionOpen, pointsAndValue, latestB3PreEntry,
} from '@/lib/b3Contracts';
import {
  addB3Simulation, b3SimulationGate, newSimulationId, readB3Simulations,
  removeB3Simulation, type B3PaperSimulation, type B3SimulationPreview,
} from '@/lib/b3Paper';
import { signalFreshness } from '@/lib/dataFreshness';
import { B3LiveCharts } from '@/components/B3LiveCharts';
import { ArrowUpRight, ArrowDownRight, RefreshCw, FlaskConical, Wallet, PlayCircle, X } from 'lucide-react';

type Row = { symbol: string; side: string; price: number; confidence: number; stop_loss: number | null; take_profit: number | null; created_at: string; executed: boolean };

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const time = (s: string) => new Date(s).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export const B3Panel = () => {
  const { toast } = useToast();
  const [now, setNow] = useState(() => Date.now());
  // Simulações B3 ficam só neste navegador, separadas do ledger demo em USDT.
  const [simulations, setSimulations] = useState<B3PaperSimulation[]>(() => readB3Simulations());
  const [pending, setPending] = useState<{ asset: B3Asset; preview: B3SimulationPreview } | null>(null);
  // Modo da conta B3 salvo no navegador; a B3 só gera sinais, nunca envia ordens.
  const [b3Demo, setB3Demo] = useState(() => localStorage.getItem('b3_account_mode') !== 'real');
  const changeB3Demo = (demo: boolean) => {
    localStorage.setItem('b3_account_mode', demo ? 'demo' : 'real');
    setB3Demo(demo);
  };
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const open = isB3SessionOpen(new Date(now));
  const { data = [], isLoading, isFetching, error, dataUpdatedAt, refetch } = useQuery({
    queryKey: ['b3-panel-signals'],
    queryFn: async () => {
      const { data, error } = await supabase.from('b3_signals')
        .select('symbol, side, price, confidence, stop_loss, take_profit, created_at, executed')
        .order('created_at', { ascending: false }).limit(20);
      if (error) throw error;
      return (data ?? []) as Row[];
    },
    refetchInterval: 15000,
    retry: false,
  });

  const confirmSimulation = () => {
    const selected = pending;
    if (!selected) return;
    const { preview } = selected;
    const simulation: B3PaperSimulation = {
      id: newSimulationId(),
      asset: selected.asset,
      symbol: preview.symbol,
      side: preview.side,
      entryPrice: preview.entryPrice,
      stopLoss: preview.stopLoss,
      takeProfit: preview.takeProfit,
      confidence: preview.confidence,
      contracts: preview.contracts,
      openedAt: new Date().toISOString(),
      signalAt: preview.signalAt,
    };
    setSimulations(addB3Simulation(simulation));
    setPending(null);
    toast({
      title: 'Simulação registrada',
      description: `${preview.symbol} ${preview.side === 'BUY' ? 'compra' : 'venda'} a ${preview.entryPrice.toLocaleString('pt-BR')} · paper, sem ordem real.`,
    });
  };

  const endSimulation = (id: string) => {
    setSimulations(removeB3Simulation(id));
    toast({ title: 'Simulação encerrada', description: 'Registro local removido. Nenhuma ordem foi enviada.' });
  };

  const card = (asset: B3Asset) => {
    const info = B3_ASSETS[asset];
    const last = latestB3PreEntry(data, asset, new Date(now));
    const freshness = last ? signalFreshness(last.created_at, now) : null;
    const sl = last?.stop_loss != null ? pointsAndValue(asset, last.price, last.stop_loss) : null;
    const tp = last?.take_profit != null ? pointsAndValue(asset, last.price, last.take_profit) : null;
    const gate = b3SimulationGate(asset, last, new Date(now), { unavailable: Boolean(error) });
    const gateReason = 'reason' in gate ? gate.reason : null;
    const openSimulation = [...simulations].reverse().find((simulation) => simulation.asset === asset);
    return (
      <div key={asset} aria-label={`Sinal pré-entrada ${info.name}`} className="rounded-lg border border-border p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-sm text-muted-foreground">{info.name}</p>
            <p className="text-lg font-semibold">{activeContract(asset, new Date(now)) ?? '—'}</p>
          </div>
          <Badge variant="outline" className="shrink-0">Sem execução</Badge>
        </div>
        {last && (freshness !== 'recent' || !open || error) && <p role="status" className="text-xs text-warning">
          {error ? 'Atualização indisponível — mostrando o último sinal recebido.' : !open ? 'Pregão fechado — sinal histórico, não é uma entrada atual.' : freshness === 'invalid' ? 'Horário do sinal inválido — não use como entrada atual.' : 'Sinal com mais de 5 minutos — preço antigo, não use como entrada atual.'}
        </p>}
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
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="w-full"
          disabled={!gate.allowed}
          onClick={() => { if (gate.allowed) setPending({ asset, preview: gate.preview }); }}
          aria-label={`Simular entrada ${info.name}`}
        >
          <PlayCircle aria-hidden="true" className="mr-2 h-4 w-4" />Simular entrada
        </Button>
        {gateReason ? <p className="text-xs text-muted-foreground">{gateReason}</p> : null}
        {openSimulation && (
          <div className="space-y-1 rounded-md border border-primary/30 bg-primary/5 p-2 text-xs" aria-label={`Simulação aberta ${info.name}`}>
            <p className="font-medium">
              Simulação aberta · {openSimulation.side === 'BUY' ? 'Compra' : 'Venda'} · {openSimulation.contracts} contrato
            </p>
            <p className="text-muted-foreground">
              Entrada {openSimulation.entryPrice.toLocaleString('pt-BR')} · {time(openSimulation.openedAt)} · paper
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2"
              onClick={() => endSimulation(openSimulation.id)}
              aria-label={`Encerrar simulação ${info.name}`}
            >
              <X aria-hidden="true" className="mr-1 h-3 w-3" />Encerrar simulação
            </Button>
          </div>
        )}
        <p className="text-xs text-muted-foreground">1 ponto = {brl(info.pointValue)} por contrato</p>
      </div>
    );
  };

  return (
    <Card aria-label="Mini índice e mini dólar" className="workspace-card">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="text-lg">Mini índice e mini dólar</CardTitle>
        <div className="flex items-center gap-2">
          <Badge variant="outline">{open ? 'Pregão aberto' : 'Pregão fechado'} · 09:00–17:50</Badge>
          <Badge variant={b3Demo ? 'outline' : 'destructive'}>{b3Demo ? 'Demo' : 'Conta real'}</Badge>
          <Button
            variant="outline"
            size="icon"
            aria-label={b3Demo ? 'Mudar B3 para conta real' : 'Mudar B3 para conta demo'}
            title={b3Demo ? 'Mudar para conta real' : 'Mudar para conta demo'}
            onClick={() => changeB3Demo(!b3Demo)}
          >
            {b3Demo ? <FlaskConical className="h-4 w-4 text-primary" /> : <Wallet className="h-4 w-4 text-destructive" />}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <B3LiveCharts />
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{dataUpdatedAt ? `Última consulta: ${time(new Date(dataUpdatedAt).toISOString())}` : 'Sem consulta concluída'} · preço do sinal, não cotação ao vivo</span>
          <Button variant="ghost" size="sm" disabled={isFetching} onClick={() => void refetch()}><RefreshCw aria-hidden="true" className={`mr-2 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />Atualizar sinais</Button>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">{card('WIN')}{card('WDO')}</div>
        <p className="text-xs text-muted-foreground">“Simular entrada” abre a confirmação com entrada, stop, alvo e risco. A simulação fica só neste navegador e não envia ordem à corretora.</p>
        {isLoading && <p className="text-sm text-muted-foreground">Carregando sinais…</p>}
        {error && <p role="alert" className="text-sm text-warning">Não foi possível atualizar os sinais. Confira sua conexão e o acesso de administrador; dados anteriores podem estar desatualizados.</p>}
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

      <Dialog open={Boolean(pending)} onOpenChange={(isOpen) => { if (!isOpen) setPending(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Confirmar simulação{pending ? ` — ${B3_ASSETS[pending.asset].name}` : ''}
            </DialogTitle>
            <DialogDescription>Revise o sinal pré-entrada antes de abrir a entrada paper.</DialogDescription>
          </DialogHeader>
          {pending && (
            <div className="space-y-3 text-sm">
              <p className={`flex items-center gap-2 text-xl font-semibold ${pending.preview.side === 'BUY' ? 'text-success' : 'text-destructive'}`}>
                {pending.preview.side === 'BUY' ? <ArrowUpRight aria-hidden="true" className="h-6 w-6 shrink-0" /> : <ArrowDownRight aria-hidden="true" className="h-6 w-6 shrink-0" />}
                {pending.preview.side === 'BUY' ? 'Compra' : 'Venda'} · {pending.preview.symbol}
              </p>
              <dl className="grid grid-cols-2 gap-2 tabular-nums">
                <dt className="text-muted-foreground">Entrada</dt><dd className="text-right">{pending.preview.entryPrice.toLocaleString('pt-BR')}</dd>
                <dt className="text-muted-foreground">Contratos</dt><dd className="text-right">{pending.preview.contracts}</dd>
                <dt className="text-muted-foreground">Stop</dt><dd className="text-right">{pending.preview.stop ? `${pending.preview.stop.points.toLocaleString('pt-BR')} pts · ${brl(pending.preview.riskBrl ?? 0)}` : '—'}</dd>
                <dt className="text-muted-foreground">Alvo</dt><dd className="text-right">{pending.preview.target ? `${pending.preview.target.points.toLocaleString('pt-BR')} pts · ${brl(pending.preview.rewardBrl ?? 0)}` : '—'}</dd>
                <dt className="text-muted-foreground">Risco : retorno</dt><dd className="text-right">{pending.preview.rr ? `1 : ${pending.preview.rr.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}` : '—'}</dd>
                <dt className="text-muted-foreground">Confiança</dt><dd className="text-right">{pending.preview.confidence}%</dd>
                <dt className="text-muted-foreground">Sinal recebido</dt><dd className="text-right">{time(pending.preview.signalAt)}</dd>
              </dl>
              <p className="rounded-md border border-warning/30 bg-warning/10 p-2 text-xs text-warning">
                Nenhuma ordem é enviada à corretora. A simulação fica apenas neste navegador e não altera o saldo demo em USDT.
              </p>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPending(null)}>Cancelar</Button>
            <Button type="button" onClick={confirmSimulation}>Confirmar simulação</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
};
