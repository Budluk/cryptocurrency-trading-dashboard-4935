import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RefreshCw } from 'lucide-react';
import { evaluateDemoTrades } from '@/lib/demoEvaluation';

const usd = (value: number) => value.toLocaleString('pt-BR', { style: 'currency', currency: 'USD' });

export function DemoEvaluationPanel() {
  const [fee, setFee] = useState('0');
  const [userId, setUserId] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let active = true;
    let changed = false;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      changed = true;
      if (active) setUserId(session?.user.id ?? null);
    });
    void supabase.auth.getSession().then(({ data }) => {
      if (active && !changed) setUserId(data.session?.user.id ?? null);
    });
    return () => { active = false; subscription.unsubscribe(); };
  }, []);
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['demo-evaluation', userId],
    enabled: Boolean(userId),
    queryFn: async () => {
      if (!userId) throw new Error('session');
      const { data, error } = await supabase.from('demo_trades')
        .select('id, created_at, pnl, entry_price, exit_price, quantity')
        .eq('user_id', userId).order('created_at', { ascending: false }).limit(200);
      if (error) throw error;
      return data ?? [];
    },
    retry: false,
    staleTime: 30_000,
  });
  const result = fee.trim() ? evaluateDemoTrades(data ?? [], Number(fee)) : null;
  return (
    <section aria-label="Avaliação demo" className="space-y-4 py-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-2">
          <Label htmlFor="demo-fee">Custo estimado por lado (%)</Label>
          <Input id="demo-fee" type="number" min="0" max="1" step="0.001" value={fee} onChange={e => setFee(e.target.value)} aria-invalid={!result} className="w-40" />
        </div>
        <Button variant="outline" size="sm" disabled={isFetching || !userId} onClick={() => void refetch()}>
          <RefreshCw className={`mr-2 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />Atualizar resultados
        </Button>
      </div>
      {!result && <p role="alert" className="text-sm text-destructive">Informe um custo entre 0% e 1%.</p>}
      {userId === null ? <p role="status" className="text-sm text-muted-foreground">Entre na sua conta para consultar suas operações demo encerradas.</p>
        : userId === undefined ? <p role="status" className="text-sm text-muted-foreground">Conferindo sua sessão…</p>
        : error ? <p role="alert" className="text-sm text-warning">Resultados indisponíveis. Confira sua conexão e tente atualizar.</p>
        : isFetching && !data ? <p role="status" className="text-sm text-muted-foreground">Carregando operações demo…</p>
        : result && <>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 text-sm tabular-nums">
            {[
              ['Operações encerradas', String(result.count)], ['Acertos após custos', `${result.winRate.toFixed(1)}%`],
              ['Resultado bruto', usd(result.gross)], ['Custos estimados', usd(result.costs)],
              ['Resultado após custos', usd(result.net)], ['Maior queda acumulada', usd(result.maxDrawdown)],
              ['Maior sequência de perdas', String(result.maxLossStreak)],
            ].map(([label, value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="mt-1 font-semibold">{value}</dd></div>)}
          </dl>
          {!result.count && <p className="text-sm text-muted-foreground">Nenhuma operação demo encerrada nesta conta.</p>}
        </>}
      <p className="text-xs text-muted-foreground">Últimas 200 operações demo encerradas. Custos hipotéticos de entrada e saída; não alteram seu saldo. Sem estimativa de slippage. O ciclo demo determinístico testa o funcionamento, não comprova a estratégia nem garante lucro.</p>
    </section>
  );
}