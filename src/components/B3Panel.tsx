import { useQuery } from '@tanstack/react-query';
import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import {
  B3_ASSETS, B3Asset, activeContract, assetOf, contractExpiry, isB3SessionOpen, pointsAndValue, latestB3PreEntry,
} from '@/lib/b3Contracts';
import {
  B3_MAX_CONTRACTS, B3_PAPER_LIMITS, B3_TRADING_COSTS, b3AutoCloseSimulations, b3ContractSizing, b3PaperCsv,
  b3PaperLimits, b3PaperReport, b3SimulationGate, b3SimulationResult, newSimulationId,
  readB3Simulations, writeB3Simulations, type B3PaperReportFilter, type B3PaperReportGroup,
  type B3PaperSimulation, type B3SimulationPreview, type B3SimulationResult, type B3TickLike,
} from '@/lib/b3Paper';
import {
  b3NotificationsSupported, b3TabHidden, playB3Beep, readB3NotifyOn, readB3SoundOn, showB3BrowserNotification,
  writeB3NotifyOn, writeB3SoundOn,
} from '@/lib/b3Alerts';
import {
  b3PushSupport, hasB3PushSubscription, subscribeB3Push, unsubscribeB3Push,
} from '@/lib/b3Push';
import {
  claimB3Signal, closeB3PaperTrade, deleteB3PaperTrade, insertB3PaperTrade, listB3PaperTrades,
} from '@/lib/b3PaperRemote';
import { signalFreshness } from '@/lib/dataFreshness';
import { B3RealOrders } from '@/components/B3RealOrders';
import { ArrowUpRight, ArrowDownRight, RefreshCw, FlaskConical, Wallet, PlayCircle, X, Bell, BellOff, BellRing, Smartphone, BarChart3, Download } from 'lucide-react';

// Gráficos e notícias carregam sob demanda quando o painel B3 fica visível.
const B3LiveCharts = lazy(() => import('@/components/B3LiveCharts').then((mod) => ({ default: mod.B3LiveCharts })));

type Row = { id: string; symbol: string; side: string; price: number; confidence: number; stop_loss: number | null; take_profit: number | null; created_at: string; executed: boolean };

const CAPITAL_KEY = 'b3_capital_brl';
const DEFAULT_CAPITAL = 10_000;
const NO_TICKS: B3TickLike[] = [];
const STRATEGY_OPTIONS = ['manual', 'pullback', 'breakout', 'cruzamento', 'reversao'] as const;

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const time = (s: string) => new Date(s).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const outcomeLabel: Record<string, string> = { target: 'Alvo', stop: 'Stop', manual: 'Manual' };
const toneOf = (value: number | null | undefined) =>
  value == null || value === 0 ? 'text-muted-foreground' : value > 0 ? 'text-success' : 'text-destructive';
const fmtPct = (rate: number | null | undefined) =>
  rate != null ? `${(rate * 100).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}%` : '—';
const fmtDay = (day: string) => (/^\d{4}-\d{2}-\d{2}$/.test(day) ? day.split('-').reverse().join('/') : day);

const readCapital = () => {
  try {
    const value = Number(localStorage.getItem(CAPITAL_KEY));
    return Number.isFinite(value) && value > 0 ? value : DEFAULT_CAPITAL;
  } catch {
    return DEFAULT_CAPITAL;
  }
};

/** Aceita "162.735,50" ou "162735.5". */
const parsePrice = (raw: string) => {
  const normalized = raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.') : raw;
  const value = Number(normalized);
  return Number.isFinite(value) && value > 0 ? value : null;
};

/** Curva de capital do paper em SVG puro; memoizada para não redesenhar a cada timer do painel. */
const EquityCurve = memo(({ points }: { points: { at: string; cumulativeBrl: number }[] }) => {
  if (points.length === 0) return null;
  const W = 640;
  const H = 156;
  const PAD = { top: 12, right: 12, bottom: 22, left: 64 };
  const values = points.map((point) => point.cumulativeBrl);
  const minValue = Math.min(0, ...values);
  const maxValue = Math.max(0, ...values);
  const span = maxValue - minValue || 1;
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const xAt = (index: number) =>
    PAD.left + (points.length === 1 ? plotW / 2 : (plotW * index) / (points.length - 1));
  const yAt = (value: number) => PAD.top + ((maxValue - value) / span) * plotH;
  const line = points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${xAt(index).toFixed(1)},${yAt(point.cumulativeBrl).toFixed(1)}`)
    .join(' ');
  const baselineY = yAt(minValue).toFixed(1);
  const area = `${line} L${xAt(points.length - 1).toFixed(1)},${baselineY} L${xAt(0).toFixed(1)},${baselineY} Z`;
  const last = points[points.length - 1];
  const stroke = last.cumulativeBrl >= 0 ? 'hsl(152 72% 47%)' : 'hsl(352 82% 62%)';
  const zeroY = yAt(0);
  const gridColor = 'hsl(var(--border))';
  const mutedColor = 'hsl(var(--muted-foreground))';
  const label = `Curva de capital do paper: ${points.length} resultado${points.length > 1 ? 's' : ''}, acumulado final ${brl(last.cumulativeBrl)}.`;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full tabular-nums">
      {[maxValue, 0, minValue].map((value, index) => (
        <g key={`grid-${index}`}>
          <line
            x1={PAD.left}
            x2={W - PAD.right}
            y1={yAt(value)}
            y2={yAt(value)}
            stroke={gridColor}
            strokeOpacity={value === 0 ? 0.9 : 0.45}
            strokeDasharray={value === 0 ? '4 4' : '2 4'}
          />
          <text x={PAD.left - 6} y={yAt(value) + 3.5} textAnchor="end" fontSize={9.5} fill={mutedColor}>
            {brl(value)}
          </text>
        </g>
      ))}
      <path d={area} fill={stroke} opacity={0.14} />
      <path d={line} fill="none" stroke={stroke} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {points.length <= 24 && points.map((point, index) => (
        <circle key={`dot-${index}`} cx={xAt(index)} cy={yAt(point.cumulativeBrl)} r={2.4} fill={stroke} />
      ))}
      <circle cx={xAt(points.length - 1)} cy={yAt(last.cumulativeBrl)} r={4} fill={stroke} />
      <text x={PAD.left} y={H - 6} fontSize={9.5} fill={mutedColor}>{time(points[0].at)}</text>
      {points.length > 1 && (
        <text x={W - PAD.right} y={H - 6} textAnchor="end" fontSize={9.5} fill={mutedColor}>
          {time(last.at)} · {brl(last.cumulativeBrl)}
        </text>
      )}
      {points.length === 1 && (
        <text x={W - PAD.right} y={H - 6} textAnchor="end" fontSize={9.5} fill={mutedColor}>{brl(last.cumulativeBrl)}</text>
      )}
      <line x1={PAD.left} x2={W - PAD.right} y1={zeroY} y2={zeroY} stroke={gridColor} strokeOpacity={0.5} />
    </svg>
  );
});
EquityCurve.displayName = 'B3PaperEquityCurve';

const ReportGroupList = ({ title, groups }: { title: string; groups: B3PaperReportGroup[] }) => (
  <div className="min-w-0">
    <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h4>
    {groups.length === 0 ? (
      <p className="text-xs text-muted-foreground">Sem dados.</p>
    ) : (
      <ul className="divide-y divide-border/60 text-xs tabular-nums">
        {groups.map((group) => (
          <li key={group.key} className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 py-1.5">
            <span className="min-w-0 truncate" title={group.label}>{group.label} · {group.trades}</span>
            <span className={`shrink-0 text-right ${toneOf(group.netBrl)}`}>
              {brl(group.netBrl)}{group.winRate != null ? ` · ${fmtPct(group.winRate)}` : ''}
            </span>
          </li>
        ))}
      </ul>
    )}
  </div>
);

export const B3Panel = () => {
  const { toast } = useToast();
  const [now, setNow] = useState(() => Date.now());
  // Simulações B3 ficam na conta (com espelho local), separadas do ledger demo em USDT.
  const [simulations, setSimulations] = useState<B3PaperSimulation[]>(() => readB3Simulations());
  const [pending, setPending] = useState<{ asset: B3Asset; preview: B3SimulationPreview; signalId?: string } | null>(null);
  const [pendingStrategy, setPendingStrategy] = useState<string>('manual');
  const [closing, setClosing] = useState<{ simulation: B3PaperSimulation; exitPrice: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [capital, setCapital] = useState(readCapital);
  const [soundOn, setSoundOn] = useState(readB3SoundOn);
  const [notifyOn, setNotifyOn] = useState(readB3NotifyOn);
  // Web Push (app fechado): assinatura do navegador + linha em push_subscriptions.
  const [pushOn, setPushOn] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  // Filtros e expansão do relatório do paper.
  const [filterAsset, setFilterAsset] = useState<'all' | B3Asset>('all');
  const [filterOutcome, setFilterOutcome] = useState<'all' | 'target' | 'stop' | 'manual'>('all');
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');
  const [showAllHistory, setShowAllHistory] = useState(false);
  const notifiedSignal = useRef<string | null>(null);
  const autoClosing = useRef<Set<string>>(new Set());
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

  useEffect(() => {
    let alive = true;
    hasB3PushSubscription()
      .then((on) => { if (alive) setPushOn(on); })
      .catch(() => { /* sem service worker/Push API: botão tenta e explica */ });
    return () => { alive = false; };
  }, []);

  // O servidor é a fonte principal; o navegador guarda um espelho de apoio.
  useEffect(() => {
    writeB3Simulations(simulations);
  }, [simulations]);

  useEffect(() => {
    let alive = true;
    listB3PaperTrades()
      .then((rows) => {
        if (!alive) return;
        setSimulations((prev) => {
          const byId = new Map(rows.map((row) => [row.id, row]));
          // Preserva simulações antigas que só existiam neste navegador.
          for (const local of prev) if (!byId.has(local.id)) byId.set(local.id, local);
          return [...byId.values()]
            .sort((a, b) => a.openedAt.localeCompare(b.openedAt))
            .slice(-200);
        });
      })
      .catch(() => { /* mantém o espelho local se o servidor não responder */ });
    return () => { alive = false; };
  }, []);
  const open = isB3SessionOpen(new Date(now));
  const { data = [], isLoading, isFetching, error, dataUpdatedAt, refetch } = useQuery({
    queryKey: ['b3-panel-signals'],
    queryFn: async () => {
      const { data, error } = await supabase.from('b3_signals')
        .select('id, symbol, side, price, confidence, stop_loss, take_profit, created_at, executed')
        .order('created_at', { ascending: false }).limit(20);
      if (error) throw error;
      return (data ?? []) as Row[];
    },
    refetchInterval: 15000,
    retry: false,
  });

  // Avisa (toast + bipe opcional) quando chega um sinal novo e realmente utilizável.
  useEffect(() => {
    const newest = data[0];
    if (!newest) return;
    const key = `${newest.created_at}|${newest.symbol}|${newest.side}`;
    if (notifiedSignal.current === null) {
      notifiedSignal.current = key; // primeira carga não é "sinal novo"
      return;
    }
    if (notifiedSignal.current === key) return;
    notifiedSignal.current = key;

    const asset = assetOf(newest.symbol);
    if (!asset) return;
    const usable = newest.executed === false
      && newest.confidence >= 80
      && newest.symbol === activeContract(asset)
      && signalFreshness(newest.created_at, Date.now()) === 'recent'
      && isB3SessionOpen();
    if (!usable) return;

    toast({
      title: `Novo sinal · ${B3_ASSETS[asset].name}`,
      description: `${newest.symbol} · ${newest.side === 'BUY' ? 'compra' : 'venda'} a ${newest.price.toLocaleString('pt-BR')} · ${newest.confidence}% de confiança`,
    });
    if (soundOn) playB3Beep('signal');
    // Notificação do navegador só faz sentido com a aba em segundo plano;
    // com o app fechado o aviso vem pelo Web Push do webhook (botão ao lado).
    if (notifyOn && b3TabHidden()) {
      showB3BrowserNotification(
        `Sinal B3 · ${B3_ASSETS[asset].name}`,
        `${newest.symbol} · ${newest.side === 'BUY' ? 'compra' : 'venda'} a ${newest.price.toLocaleString('pt-BR')} · ${newest.confidence}% · paper, sem ordem real`,
        'b3-signal',
      );
    }
  }, [data, soundOn, notifyOn, toast]);

  const openSimulations = simulations.filter((simulation) => !simulation.closedAt);
  const openIds = openSimulations.map((simulation) => simulation.id).join(',');
  const tickSymbols = [...new Set(openSimulations.map((simulation) => simulation.symbol))].sort().join(',');
  const tickSince = openSimulations.reduce<string | null>((earliest, simulation) => {
    if (!Number.isFinite(Date.parse(simulation.openedAt))) return earliest;
    return !earliest || Date.parse(simulation.openedAt) < Date.parse(earliest) ? simulation.openedAt : earliest;
  }, null);

  // Ticks são os preços dos alertas válidos do TradingView (b3_ticks), não cotação ao vivo.
  const ticksQuery = useQuery({
    queryKey: ['b3-panel-ticks', tickSymbols, tickSince],
    queryFn: async () => {
      const { data, error } = await supabase.from('b3_ticks')
        .select('symbol, price, created_at')
        .in('symbol', tickSymbols.split(','))
        .gt('created_at', tickSince ?? new Date().toISOString())
        .order('created_at', { ascending: true })
        .limit(500);
      if (error) throw error;
      return (data ?? []) as B3TickLike[];
    },
    enabled: openSimulations.length > 0 && tickSince != null,
    refetchInterval: 15000,
    retry: false,
  });
  const ticks = ticksQuery.data ?? NO_TICKS;

  /** Bipe e notificação (aba em segundo plano) quando a simulação encerra, manual ou automaticamente. */
  const alertPaperClose = (simulation: B3PaperSimulation, result: B3SimulationResult, automatic: boolean) => {
    if (soundOn) playB3Beep(result.outcome === 'stop' ? 'stop' : 'close');
    if (notifyOn && b3TabHidden()) {
      showB3BrowserNotification(
        `${automatic ? 'Saída automática' : 'Simulação encerrada'} · ${outcomeLabel[result.outcome]}`,
        `${simulation.symbol} · ${result.points.toLocaleString('pt-BR')} pts · ${brl(result.brl)} · paper, sem ordem real`,
        'b3-paper',
      );
    }
  };

  // Saída automática paper: fecha no stop/alvo quando um tick posterior à abertura o toca.
  useEffect(() => {
    if (!openIds || ticks.length === 0) return;
    const autoClosed = b3AutoCloseSimulations(simulations, ticks).filter((close) => !autoClosing.current.has(close.id));
    if (autoClosed.length === 0) return;
    for (const close of autoClosed) autoClosing.current.add(close.id);
    const byId = new Map(autoClosed.map((close) => [close.id, close]));
    setSimulations((prev) => prev.map((simulation) => {
      const close = byId.get(simulation.id);
      if (!close || simulation.closedAt) return simulation;
      return {
        ...simulation,
        closedAt: close.closedAt,
        exitPrice: close.exitPrice,
        outcome: close.outcome,
        resultPoints: close.result.points,
        resultBrl: close.result.brl,
        grossBrl: close.result.grossBrl,
        feesBrl: close.result.feesBrl,
        irBrl: close.result.irBrl,
      };
    }));
    for (const close of autoClosed) {
      const source = simulations.find((simulation) => simulation.id === close.id);
      if (source?.savedToAccount) {
        closeB3PaperTrade(source.id, close.exitPrice, close.result, close.closedAt).catch(() => {
          toast({
            title: 'Saída automática salva só neste navegador',
            description: 'Não foi possível gravar o encerramento no servidor; o registro local foi atualizado.',
            variant: 'destructive',
          });
        });
      }
      if (source) alertPaperClose(source, close.result, true);
      toast({
        title: `Saída automática · ${outcomeLabel[close.result.outcome]}`,
        description: `${close.symbol} saiu a ${close.exitPrice.toLocaleString('pt-BR')} · ${close.result.points.toLocaleString('pt-BR')} pts · líquido ${brl(close.result.brl)} (bruto ${brl(close.result.grossBrl)}, custos ${brl(close.result.feesBrl)}, IR ${brl(close.result.irBrl)}) · preço de alerta TradingView, paper, sem ordem real.`,
      });
    }
    // alertPaperClose lê as preferências atuais via estado soundOn/notifyOn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openIds, ticks, simulations, soundOn, notifyOn, toast]);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    writeB3SoundOn(next);
  };

  const persistNotify = (next: boolean) => {
    setNotifyOn(next);
    writeB3NotifyOn(next);
  };

  const toggleNotifications = async () => {
    if (notifyOn) {
      persistNotify(false);
      toast({ title: 'Notificações do navegador desativadas', description: 'O aviso no painel e o bipe continuam funcionando.' });
      return;
    }
    if (!b3NotificationsSupported()) {
      toast({ title: 'Navegador sem suporte a notificações', description: 'O aviso no painel e o bipe continuam funcionando.', variant: 'destructive' });
      return;
    }
    try {
      const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (permission !== 'granted') {
        persistNotify(false);
        toast({
          title: 'Permissão de notificação não concedida',
          description: 'Libere as notificações para este site nas configurações do navegador. O aviso no painel e o bipe continuam.',
          variant: 'destructive',
        });
        return;
      }
      persistNotify(true);
      toast({
        title: 'Notificações do navegador ativadas',
        description: 'Um sinal novo e utilizável avisa quando a aba fica em segundo plano. Para avisos com o app fechado, ative o Web Push ao lado.',
      });
    } catch {
      persistNotify(false);
      toast({ title: 'Não foi possível pedir permissão de notificação', variant: 'destructive' });
    }
  };

  const togglePush = async () => {
    if (pushBusy) return;
    if (pushOn) {
      setPushBusy(true);
      const ok = await unsubscribeB3Push();
      setPushBusy(false);
      if (ok) {
        setPushOn(false);
        toast({ title: 'Avisos Web Push desativados', description: 'Este navegador não recebe mais avisos de sinal B3 com o app fechado.' });
      } else {
        toast({ title: 'Não foi possível desativar o Web Push', variant: 'destructive' });
      }
      return;
    }
    const support = b3PushSupport();
    if (support !== 'ready') {
      const description = support === 'unsupported'
        ? 'Este navegador não suporta Web Push (service worker + Push API). O aviso no painel e o bipe continuam funcionando.'
        : support === 'insecure'
          ? 'Web Push exige HTTPS (ou localhost). Abra o app publicado para ativar.'
          : 'Web Push não configurado neste build: falta a chave pública VITE_VAPID_PUBLIC_KEY e as variáveis VAPID na edge function.';
      toast({ title: 'Web Push indisponível', description, variant: 'destructive' });
      return;
    }
    setPushBusy(true);
    const result = await subscribeB3Push();
    setPushBusy(false);
    if (result === 'subscribed') {
      setPushOn(true);
      toast({
        title: 'Avisos Web Push ativados',
        description: 'Sinais B3 gravados pelo webhook chegam mesmo com o app fechado. Stops e saídas do paper continuam sendo avaliados no navegador.',
      });
      return;
    }
    if (result === 'denied') {
      toast({
        title: 'Permissão de notificação não concedida',
        description: 'Libere as notificações para este site nas configurações do navegador.',
        variant: 'destructive',
      });
      return;
    }
    if (result === 'store-error') {
      toast({
        title: 'Não foi possível salvar a inscrição do Web Push',
        description: 'Confira se a migration push_subscriptions foi aplicada no Supabase.',
        variant: 'destructive',
      });
      return;
    }
    toast({ title: 'Não foi possível ativar o Web Push', variant: 'destructive' });
  };

  const changeCapital = (value: string) => {
    const parsed = parsePrice(value);
    if (parsed == null) return;
    setCapital(parsed);
    try { localStorage.setItem(CAPITAL_KEY, String(parsed)); } catch { /* sem storage, sem persistência */ }
  };

  const confirmSimulation = async () => {
    const selected = pending;
    if (!selected || saving) return;
    const { preview, signalId } = selected;
    const sizing = b3ContractSizing(selected.asset, preview.entryPrice, preview.stopLoss, capital);
    const contracts = sizing?.contracts ?? 1;
    const simulation: B3PaperSimulation = {
      id: newSimulationId(),
      signalId,
      asset: selected.asset,
      symbol: preview.symbol,
      side: preview.side,
      entryPrice: preview.entryPrice,
      stopLoss: preview.stopLoss,
      takeProfit: preview.takeProfit,
      confidence: preview.confidence,
      contracts,
      openedAt: new Date().toISOString(),
      signalAt: preview.signalAt,
      strategy: pendingStrategy,
    };
    setSaving(true);
    try {
      if (signalId) {
        const claimed = await claimB3Signal(signalId);
        if (!claimed) {
          setPending(null);
          toast({
            title: 'Sinal já utilizado',
            description: 'Este sinal já foi consumido por outra simulação. Aguarde o próximo sinal.',
            variant: 'destructive',
          });
          return;
        }
      }
      const saved = await insertB3PaperTrade(simulation, signalId);
      setSimulations((prev) => [...prev, saved].sort((a, b) => a.openedAt.localeCompare(b.openedAt)));
      setPending(null);
      toast({
        title: 'Simulação registrada',
        description: `${preview.symbol} ${preview.side === 'BUY' ? 'compra' : 'venda'} a ${preview.entryPrice.toLocaleString('pt-BR')} · ${contracts} contrato${contracts > 1 ? 's' : ''} · salva na sua conta · paper, sem ordem real.`,
      });
    } catch {
      setSimulations((prev) => [...prev, simulation]);
      setPending(null);
      toast({
        title: 'Simulação salva só neste navegador',
        description: 'Não foi possível gravar no servidor. O registro local foi mantido; tente novamente mais tarde.',
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  const discardSimulation = async (id: string) => {
    const removed = simulations.find((simulation) => simulation.id === id);
    if (!removed) return;
    setSimulations((prev) => prev.filter((simulation) => simulation.id !== id));
    if (!removed.savedToAccount) {
      toast({ title: 'Simulação descartada', description: 'Registro local removido sem resultado. Nenhuma ordem foi enviada.' });
      return;
    }
    try {
      await deleteB3PaperTrade(id);
      toast({ title: 'Simulação descartada', description: 'Registro removido sem resultado. Nenhuma ordem foi enviada.' });
    } catch {
      if (removed) {
        setSimulations((prev) =>
          prev.some((simulation) => simulation.id === removed.id)
            ? prev
            : [...prev, removed].sort((a, b) => a.openedAt.localeCompare(b.openedAt)),
        );
      }
      toast({
        title: 'Não foi possível descartar',
        description: 'O servidor não confirmou a remoção. A simulação foi mantida; tente novamente.',
        variant: 'destructive',
      });
    }
  };

  const confirmClose = async () => {
    if (!closing) return;
    const exitPrice = parsePrice(closing.exitPrice);
    if (exitPrice == null) {
      toast({ title: 'Preço inválido', description: 'Informe o preço de saída em reais para encerrar a simulação.', variant: 'destructive' });
      return;
    }
    const result = b3SimulationResult(closing.simulation, exitPrice);
    if (!result) {
      toast({ title: 'Não foi possível calcular', description: 'Confira o preço de saída e tente de novo.', variant: 'destructive' });
      return;
    }
    const closedAt = new Date().toISOString();
    const closed: B3PaperSimulation = {
      ...closing.simulation,
      closedAt,
      exitPrice,
      outcome: result.outcome,
      resultPoints: result.points,
      resultBrl: result.brl,
      grossBrl: result.grossBrl,
      feesBrl: result.feesBrl,
      irBrl: result.irBrl,
    };
    const closingSimulation = closing.simulation;
    setSimulations((prev) => prev.map((simulation) => simulation.id === closed.id ? closed : simulation));
    setClosing(null);
    alertPaperClose(closingSimulation, result, false);
    const resultText = `${result.points.toLocaleString('pt-BR')} pts · líquido ${brl(result.brl)} (bruto ${brl(result.grossBrl)}, emolumentos ${brl(result.feesBrl)}, IR ${brl(result.irBrl)})`;
    if (!closingSimulation.savedToAccount) {
      toast({
        title: `Simulação encerrada · ${outcomeLabel[result.outcome]}`,
        description: `${resultText} · registro local (não sincronizado), paper, sem ordem real.`,
      });
      return;
    }
    try {
      await closeB3PaperTrade(closed.id, exitPrice, result, closedAt);
      toast({
        title: `Simulação encerrada · ${outcomeLabel[result.outcome]}`,
        description: `${resultText} · salvo na sua conta · paper, sem ordem real.`,
      });
    } catch {
      toast({
        title: 'Resultado salvo só neste navegador',
        description: 'Não foi possível gravar o encerramento no servidor; o registro local foi atualizado.',
        variant: 'destructive',
      });
    }
  };

  const card = (asset: B3Asset) => {
    const info = B3_ASSETS[asset];
    const last = latestB3PreEntry(data, asset, new Date(now));
    const freshness = last ? signalFreshness(last.created_at, now) : null;
    const sl = last?.stop_loss != null ? pointsAndValue(asset, last.price, last.stop_loss) : null;
    const tp = last?.take_profit != null ? pointsAndValue(asset, last.price, last.take_profit) : null;
    const signalRr = sl && tp && sl.points > 0 ? tp.points / sl.points : null;
    const gate = b3SimulationGate(asset, last, new Date(now), { unavailable: Boolean(error), simulations, capital });
    const gateReason = 'reason' in gate ? gate.reason : null;
    const openSimulation = [...simulations].reverse().find((simulation) => simulation.asset === asset && !simulation.closedAt);
    const openSl = openSimulation?.stopLoss != null ? pointsAndValue(asset, openSimulation.entryPrice, openSimulation.stopLoss) : null;
    const openTp = openSimulation?.takeProfit != null ? pointsAndValue(asset, openSimulation.entryPrice, openSimulation.takeProfit) : null;
    const expiry = contractExpiry(asset, new Date(now));
    const sideTone = last?.side === 'BUY' ? 'text-success' : last?.side === 'SELL' ? 'text-destructive' : 'text-muted-foreground';
    const sideBg = last?.side === 'BUY' ? 'bg-success/10 border-success/30' : last?.side === 'SELL' ? 'bg-destructive/10 border-destructive/30' : 'bg-secondary/40 border-border';
    return (
      <div key={asset} aria-label={`Sinal pré-entrada ${info.name}`} className="overflow-hidden rounded-lg border border-border bg-secondary/10">
        <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-secondary/20 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-md bg-background text-[10px] font-bold tracking-wide text-foreground/80 ring-1 ring-border">
              {asset}
            </span>
            <div>
              <p className="text-sm font-medium leading-tight">{info.name}</p>
              <p className="text-xs tabular-nums text-muted-foreground">{activeContract(asset, new Date(now)) ?? '—'}</p>
            </div>
          </div>
          <Badge variant="outline" className="shrink-0 text-[10px]">Sem execução</Badge>
        </div>
        <div className="space-y-3 p-4">
        {expiry && expiry.daysLeft <= 3 && (
          <p className={`text-xs ${expiry.daysLeft <= 1 ? 'text-warning' : 'text-muted-foreground'}`} role="status">
            {expiry.daysLeft === 0 ? 'Último dia deste contrato.' : `Contrato vence em ${expiry.daysLeft} dia${expiry.daysLeft > 1 ? 's' : ''}.`}
          </p>
        )}
        {last && (freshness !== 'recent' || !open || error) && <p role="status" className="rounded-md border border-warning/30 bg-warning/5 px-2 py-1.5 text-xs text-warning">
          {error ? 'Atualização indisponível — mostrando o último sinal recebido.' : !open ? 'Pregão fechado — sinal histórico, não é uma entrada atual.' : freshness === 'invalid' ? 'Horário do sinal inválido — não use como entrada atual.' : 'Sinal com mais de 5 minutos — preço antigo, não use como entrada atual.'}
        </p>}
        <div role="status" aria-live="polite" className={`rounded-lg border px-3 py-3 ${sideBg}`}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Último sinal pré-entrada</p>
              {last ? (
                <p className={`mt-1 flex items-center gap-2 text-xl font-semibold ${sideTone}`}>
                  {last.side === 'BUY' ? <ArrowUpRight aria-hidden="true" className="h-5 w-5 shrink-0" /> : <ArrowDownRight aria-hidden="true" className="h-5 w-5 shrink-0" />}
                  {last.side === 'BUY' ? 'Compra' : 'Venda'}
                </p>
              ) : <p className="mt-1 text-sm text-muted-foreground">{isLoading ? 'Carregando…' : error ? 'Sinais indisponíveis' : 'Aguardando sinal'}</p>}
            </div>
            {last && (
              <div className="text-right">
                <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Entrada</p>
                <p className="mt-1 text-lg font-semibold tabular-nums">{last.price.toLocaleString('pt-BR')}</p>
              </div>
            )}
          </div>
        </div>
        {last ? (
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm tabular-nums">
            <div className="flex items-baseline justify-between gap-2 border-b border-border/40 pb-1"><dt className="text-muted-foreground">Saída stop</dt>
            <dd className="text-right">{sl && last.stop_loss != null ? `${last.stop_loss.toLocaleString('pt-BR')}` : '—'}</dd></div>
            <div className="flex items-baseline justify-between gap-2 border-b border-border/40 pb-1"><dt className="text-muted-foreground">Saída alvo</dt>
            <dd className="text-right">{tp && last.take_profit != null ? `${last.take_profit.toLocaleString('pt-BR')}` : '—'}</dd></div>
            <div className="flex items-baseline justify-between gap-2"><dt className="text-muted-foreground">Risco</dt>
            <dd className="text-right text-destructive/90">{sl && last.stop_loss != null ? `${sl.points.toLocaleString('pt-BR')} pts · ${brl(-sl.brl)}` : '—'}</dd></div>
            <div className="flex items-baseline justify-between gap-2"><dt className="text-muted-foreground">Alvo</dt>
            <dd className="text-right text-success/90">{tp && last.take_profit != null ? `${tp.points.toLocaleString('pt-BR')} pts · ${brl(tp.brl)}` : '—'}</dd></div>
            <div className="flex items-baseline justify-between gap-2 border-t border-border/40 pt-1"><dt className="text-muted-foreground">R:R</dt><dd className="text-right">{signalRr != null ? `1 : ${signalRr.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}` : '—'}</dd></div>
            <div className="flex items-baseline justify-between gap-2 border-t border-border/40 pt-1"><dt className="text-muted-foreground">Confiança</dt><dd className="text-right">{last.confidence}%</dd></div>
            <div className="col-span-2 flex items-baseline justify-between gap-2 text-xs"><dt className="text-muted-foreground">Recebido</dt><dd className="text-right text-muted-foreground">{time(last.created_at)}</dd></div>
          </dl>
        ) : null}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="w-full"
          disabled={!gate.allowed}
          onClick={() => { if (gate.allowed) { setPendingStrategy('manual'); setPending({ asset, preview: gate.preview, signalId: last?.id }); } }}
          aria-label={`Simular entrada ${info.name}`}
        >
          <PlayCircle aria-hidden="true" className="mr-2 h-4 w-4" />Simular entrada
        </Button>
        {gateReason ? <p className="text-xs text-muted-foreground">{gateReason}</p> : null}
        {openSimulation && (
          <div className="space-y-2 rounded-md border border-primary/30 bg-primary/5 p-2 text-xs" aria-label={`Simulação aberta ${info.name}`}>
            <p className="font-medium">
              Simulação aberta · {openSimulation.side === 'BUY' ? 'Compra' : 'Venda'} · {openSimulation.contracts} contrato{openSimulation.contracts > 1 ? 's' : ''}
            </p>
            <p className="text-muted-foreground">
              Entrada {openSimulation.entryPrice.toLocaleString('pt-BR')} · {time(openSimulation.openedAt)} · paper
            </p>
            <p className="text-muted-foreground">
              Saída stop {openSimulation.stopLoss != null && openSl ? `${openSimulation.stopLoss.toLocaleString('pt-BR')} (${brl(-openSl.brl * openSimulation.contracts)})` : '—'}
              {' · '}Saída alvo {openSimulation.takeProfit != null && openTp ? `${openSimulation.takeProfit.toLocaleString('pt-BR')} (${brl(openTp.brl * openSimulation.contracts)})` : '—'}
            </p>
            <div className="flex flex-wrap gap-1">
              <Button
                type="button"
                size="sm"
                className="h-7 px-2"
                onClick={() => setClosing({ simulation: openSimulation, exitPrice: String(openSimulation.entryPrice) })}
                aria-label={`Encerrar simulação ${info.name} com resultado`}
              >
                Encerrar com resultado
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2"
                onClick={() => discardSimulation(openSimulation.id)}
                aria-label={`Descartar simulação ${info.name}`}
              >
                <X aria-hidden="true" className="mr-1 h-3 w-3" />Descartar
              </Button>
            </div>
          </div>
        )}
        <p className="text-xs text-muted-foreground">1 ponto = {brl(info.pointValue)} por contrato</p>
        </div>
      </div>
    );
  };

  // Relatório do paper memoizado: o relógio do painel (15 s) não recalcula curva/grupos à toa.
  const reportFilter = useMemo<B3PaperReportFilter>(() => ({
    asset: filterAsset,
    outcome: filterOutcome,
    fromDay: filterFrom || undefined,
    toDay: filterTo || undefined,
  }), [filterAsset, filterOutcome, filterFrom, filterTo]);
  const report = useMemo(() => b3PaperReport(simulations, reportFilter), [simulations, reportFilter]);
  const stats = report.stats;
  const hasFilter = filterAsset !== 'all' || filterOutcome !== 'all' || Boolean(filterFrom) || Boolean(filterTo);
  const historyRows = useMemo(() => [...report.filteredClosed].reverse(), [report.filteredClosed]);
  const visibleHistory = showAllHistory ? historyRows : historyRows.slice(0, 5);
  const dayLimits = b3PaperLimits('WIN', simulations, capital, new Date(now));

  const exportCsv = () => {
    if (report.filteredClosed.length === 0) {
      toast({ title: 'Nada para exportar', description: 'Nenhuma simulação encerrada no filtro atual.', variant: 'destructive' });
      return;
    }
    try {
      const blob = new Blob([`\uFEFF${b3PaperCsv(report.filteredClosed)}`], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `b3-paper-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast({
        title: 'Relatório exportado',
        description: `${report.filteredClosed.length} simulação${report.filteredClosed.length > 1 ? 'ões encerradas' : ' encerrada'} em CSV (separador ;, compatível com Excel).`,
      });
    } catch {
      toast({ title: 'Não foi possível exportar', description: 'O navegador bloqueou o download do CSV. Tente novamente.', variant: 'destructive' });
    }
  };

  const pendingSizing = pending ? b3ContractSizing(pending.asset, pending.preview.entryPrice, pending.preview.stopLoss, capital) : null;
  const pendingRisk = pendingSizing?.riskPerContractBrl != null ? pendingSizing.riskPerContractBrl * pendingSizing.contracts : null;
  const closeExit = closing ? parsePrice(closing.exitPrice) : null;
  const closeResult = closing && closeExit != null ? b3SimulationResult(closing.simulation, closeExit) : null;

  return (
    <Card aria-label="Mini índice e mini dólar" className="workspace-card">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-4">
        <CardTitle className="flex items-center gap-2 text-lg">
          <span className="grid h-8 w-8 place-items-center rounded-md bg-primary/10 text-primary ring-1 ring-primary/20" aria-hidden="true">
            <BarChart3 className="h-4 w-4" />
          </span>
          Mini índice e mini dólar
        </CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">{open ? 'Pregão aberto' : 'Pregão fechado'} · 09:00–17:50</Badge>
          <Badge variant={b3Demo ? 'outline' : 'destructive'}>{b3Demo ? 'Demo' : 'Conta real'}</Badge>
          <Button
            variant="ghost"
            size="icon"
            aria-label={soundOn ? 'Silenciar aviso de sinal' : 'Ativar aviso sonoro de sinal'}
            aria-pressed={soundOn}
            title={soundOn ? 'Silenciar aviso sonoro' : 'Ativar aviso sonoro'}
            onClick={toggleSound}
          >
            {soundOn ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4 text-muted-foreground" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={notifyOn ? 'Desativar notificações do navegador' : 'Ativar notificações do navegador'}
            aria-pressed={notifyOn}
            title={notifyOn ? 'Desativar notificações do navegador (aba em segundo plano)' : 'Ativar notificações do navegador (aba em segundo plano)'}
            onClick={() => void toggleNotifications()}
          >
            {notifyOn ? <BellRing className="h-4 w-4 text-primary" /> : <Bell className="h-4 w-4 text-muted-foreground" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={pushOn ? 'Desativar avisos Web Push (app fechado)' : 'Ativar avisos Web Push (app fechado)'}
            aria-pressed={pushOn}
            title={pushOn ? 'Desativar avisos Web Push (app fechado)' : 'Ativar avisos Web Push (app fechado)'}
            disabled={pushBusy}
            onClick={() => void togglePush()}
          >
            <Smartphone className={`h-4 w-4 ${pushOn ? 'text-primary' : 'text-muted-foreground'}`} />
          </Button>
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
      <CardContent className="space-y-5 pt-5">
        <Suspense fallback={<Skeleton className="h-72 w-full rounded-lg" aria-hidden="true" />}>
          <B3LiveCharts />
        </Suspense>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{dataUpdatedAt ? `Última consulta: ${time(new Date(dataUpdatedAt).toISOString())}` : 'Sem consulta concluída'} · preço do sinal, não cotação ao vivo</span>
          <Button variant="ghost" size="sm" disabled={isFetching} onClick={() => void refetch()}><RefreshCw aria-hidden="true" className={`mr-2 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />Atualizar sinais</Button>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">{card('WIN')}{card('WDO')}</div>
        <p className="text-xs text-muted-foreground tabular-nums" aria-label="Limites do paper B3">
          Hoje (BRT): {brl(dayLimits.dailyPnlBrl)} ({dayLimits.dailyPnlPct.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}% do capital) · {dayLimits.tradesToday}/{B3_PAPER_LIMITS.maxDailyTrades} trades · {dayLimits.openPositions}/{B3_PAPER_LIMITS.maxOpenPositions} posições abertas · perda máx. {B3_PAPER_LIMITS.maxDailyLossPct}%/dia · pausa de {B3_PAPER_LIMITS.killPauseHours}h após {B3_PAPER_LIMITS.killLosses} perdas · cooldown de {B3_PAPER_LIMITS.stopCooldownMinutes} min após stop no mesmo ativo · 1 simulação aberta por ativo · sem novas simulações 10h–10h59 BRT, nos primeiros e últimos {B3_PAPER_LIMITS.firstMinutesBlocked} min do pregão e na véspera de feriado.
          {dayLimits.holidayEve ? ' Hoje é véspera de feriado: novas simulações bloqueadas.' : ''}
        </p>
        {simulations.length > 0 && (
          <section aria-label="Resultado das simulações paper" className="space-y-4 rounded-lg border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Relatório do paper</h3>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7"
                disabled={report.filteredClosed.length === 0}
                onClick={exportCsv}
                aria-label="Exportar relatório do paper em CSV"
              >
                <Download aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />Exportar CSV
              </Button>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4" aria-label="Filtros do relatório">
              <label className="flex flex-col gap-1 text-muted-foreground">
                Ativo
                <select
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                  value={filterAsset}
                  onChange={(event) => setFilterAsset(event.target.value as 'all' | B3Asset)}
                  aria-label="Filtrar por ativo"
                >
                  <option value="all">Todos</option>
                  <option value="WIN">Mini índice (WIN)</option>
                  <option value="WDO">Mini dólar (WDO)</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-muted-foreground">
                Resultado
                <select
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                  value={filterOutcome}
                  onChange={(event) => setFilterOutcome(event.target.value as 'all' | 'target' | 'stop' | 'manual')}
                  aria-label="Filtrar por resultado"
                >
                  <option value="all">Todos</option>
                  <option value="target">Alvo</option>
                  <option value="stop">Stop</option>
                  <option value="manual">Manual</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-muted-foreground">
                De (fechamento)
                <Input
                  type="date"
                  value={filterFrom}
                  onChange={(event) => setFilterFrom(event.target.value)}
                  className="h-8 px-2 text-xs"
                  aria-label="Filtrar a partir do dia"
                />
              </label>
              <label className="flex flex-col gap-1 text-muted-foreground">
                Até (fechamento)
                <Input
                  type="date"
                  value={filterTo}
                  onChange={(event) => setFilterTo(event.target.value)}
                  className="h-8 px-2 text-xs"
                  aria-label="Filtrar até o dia"
                />
              </label>
            </div>
            {hasFilter && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>{report.filteredClosed.length} de {simulations.filter((simulation) => simulation.closedAt).length} encerradas no filtro · {report.openCount} aberta{report.openCount === 1 ? '' : 's'}.</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7"
                  onClick={() => { setFilterAsset('all'); setFilterOutcome('all'); setFilterFrom(''); setFilterTo(''); }}
                >
                  Limpar filtros
                </Button>
              </div>
            )}

            {stats.closed > 0 ? (
              <>
                <dl className="grid grid-cols-2 gap-2 text-sm tabular-nums sm:grid-cols-3 lg:grid-cols-4">
                  <div><dt className="text-xs text-muted-foreground">Encerradas</dt><dd>{stats.closed}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Acertos / erros</dt><dd>{stats.wins} / {stats.losses}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Taxa de acerto</dt><dd>{stats.winRate != null ? `${(stats.winRate * 100).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}%` : '—'}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Resultado líquido</dt><dd className={toneOf(stats.netBrl)}>{brl(stats.netBrl)}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Resultado bruto</dt><dd className={toneOf(stats.grossBrl)}>{brl(stats.grossBrl)}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Emolumentos + corretagem</dt><dd>{brl(stats.feesBrl)}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">IR day trade (20%)</dt><dd>{brl(stats.irBrl)}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Média por trade</dt><dd>{stats.avgBrl != null ? brl(stats.avgBrl) : '—'}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Expectativa por trade</dt><dd>{stats.expectancyBrl != null ? brl(stats.expectancyBrl) : '—'}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Fator de lucro</dt><dd>{stats.profitFactor != null ? stats.profitFactor.toLocaleString('pt-BR', { maximumFractionDigits: 2 }) : '—'}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">R médio por trade (líquido)</dt><dd className={toneOf(stats.avgRr)}>{stats.avgRr != null ? `${stats.avgRr > 0 ? '+' : ''}${stats.avgRr.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} R` : '—'}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Drawdown máximo</dt><dd className={stats.maxDrawdownBrl > 0 ? 'text-destructive' : ''}>{stats.maxDrawdownBrl > 0 ? `-${brl(stats.maxDrawdownBrl)}` : brl(0)}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Pior trade</dt><dd className={toneOf(stats.worstBrl)}>{brl(stats.worstBrl)}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Abertas agora</dt><dd>{report.openCount}</dd></div>
                </dl>

                {report.equityCurve.length > 0 && (
                  <div className="space-y-1">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Curva de capital (líquido acumulado)</h4>
                    <EquityCurve points={report.equityCurve} />
                  </div>
                )}

                <div className="grid gap-4 sm:grid-cols-3">
                  <ReportGroupList title="PnL por ativo" groups={report.byAsset} />
                  <ReportGroupList title="PnL por estratégia" groups={report.byStrategy} />
                  <ReportGroupList title="PnL por horário" groups={report.byHour} />
                </div>

                {report.daily.length > 0 && (
                  <div>
                    <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Resumo diário</h4>
                    <ul className="divide-y divide-border/60 text-xs tabular-nums">
                      {report.daily.slice(0, 7).map((day) => (
                        <li key={day.day} className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 py-1.5">
                          <span>{fmtDay(day.day)} · {day.trades} trade{day.trades === 1 ? '' : 's'} · {day.wins} acerto{day.wins === 1 ? '' : 's'} / {day.losses} perda{day.losses === 1 ? '' : 's'}</span>
                          <span className={`shrink-0 text-right font-medium ${toneOf(day.netBrl)}`}>{brl(day.netBrl)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div>
                  <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Histórico de simulações encerradas</h4>
                  <ul className="divide-y divide-border text-xs tabular-nums">
                    {visibleHistory.map((simulation) => (
                      <li key={simulation.id} className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 py-2">
                        <span className="min-w-0">
                          {simulation.symbol} · {simulation.side === 'BUY' ? 'Compra' : 'Venda'} · {outcomeLabel[simulation.outcome ?? 'manual']} · {simulation.strategy ?? 'manual'}
                          <span className="block text-muted-foreground">{time(simulation.openedAt)} → {simulation.closedAt ? time(simulation.closedAt) : '—'} · {simulation.entryPrice.toLocaleString('pt-BR')} → {(simulation.exitPrice ?? 0).toLocaleString('pt-BR')}</span>
                        </span>
                        <span className={`shrink-0 text-right ${toneOf(simulation.resultBrl)}`}>
                          {brl(simulation.resultBrl ?? 0)}
                          <span className="block text-[11px] text-muted-foreground">
                            bruto {brl(simulation.grossBrl ?? simulation.resultBrl ?? 0)} · custos {brl(simulation.feesBrl ?? 0)} · IR {brl(simulation.irBrl ?? 0)}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                  {historyRows.length > 5 && (
                    <Button type="button" variant="ghost" size="sm" className="mt-1 h-7" onClick={() => setShowAllHistory((value) => !value)}>
                      {showAllHistory ? 'Mostrar menos' : `Ver todas (${historyRows.length})`}
                    </Button>
                  )}
                </div>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">{simulations.some((simulation) => simulation.closedAt) ? 'Nenhuma simulação encerrada neste filtro.' : 'Nenhuma simulação encerrada ainda. O relatório aparece quando a primeira simulação for encerrada.'}</p>
            )}

            <p className="text-xs text-muted-foreground">
              Resultado líquido = bruto − emolumentos B3 ({brl(B3_TRADING_COSTS.emolumentsPerContractSide.WIN)} por contrato/lado no WIN; {brl(B3_TRADING_COSTS.emolumentsPerContractSide.WDO)} no WDO) − corretagem ({brl(B3_TRADING_COSTS.brokeragePerContractSide)}) − IR day trade de {(B3_TRADING_COSTS.irRateDayTrade * 100).toLocaleString('pt-BR')}% sobre o ganho positivo, com slippage de {B3_TRADING_COSTS.slippageTicks} tick na saída. Valores de referência: confira a tabela vigente da B3 e da sua corretora. Registro salvo na sua conta, com cópia local neste navegador.
            </p>
            <p className="text-xs text-muted-foreground">Saída automática: quando um alerta novo do TradingView grava um preço (tick) depois da abertura, a simulação fecha ao tocar o stop ou o alvo. É o preço do alerta, não cotação ao vivo.</p>
          </section>
        )}
        <B3RealOrders capital={capital} />
        <p className="text-xs text-muted-foreground">“Simular entrada” abre a confirmação com entrada, stop, alvo e risco. A simulação fica salva na sua conta (com cópia local) e não envia ordem à corretora.</p>
        <p className="text-xs text-muted-foreground">Avisos: com o bipe e o sino (notificações do navegador) ativados, um sinal novo utilizável e o encerramento de uma simulação (stop, alvo ou manual) avisam quando a aba está em segundo plano. O painel também avisa e oferece “Testar reconexão” quando o bridge do Profit Pro fica mais de 2 min sem atualizar. Com o app fechado não há envio pelo navegador; isso exigiria um serviço de push ou os alertas do próprio bridge (Telegram/webhook).</p>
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
                <dt className="text-muted-foreground">Contratos</dt><dd className="text-right">{pendingSizing?.contracts ?? 1}</dd>
                <dt className="text-muted-foreground">Stop</dt>
                <dd className="text-right">{pending.preview.stop && pending.preview.stopLoss != null ? `${pending.preview.stopLoss.toLocaleString('pt-BR')} · ${pending.preview.stop.points.toLocaleString('pt-BR')} pts · ${brl(-(pending.preview.riskBrl ?? 0))}/contrato` : '—'}</dd>
                <dt className="text-muted-foreground">Alvo</dt>
                <dd className="text-right">{pending.preview.target && pending.preview.takeProfit != null ? `${pending.preview.takeProfit.toLocaleString('pt-BR')} · ${pending.preview.target.points.toLocaleString('pt-BR')} pts · ${brl(pending.preview.rewardBrl ?? 0)}/contrato` : '—'}</dd>
                <dt className="text-muted-foreground">Risco : retorno</dt><dd className="text-right">{pending.preview.rr ? `1 : ${pending.preview.rr.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}` : '—'}</dd>
                <dt className="text-muted-foreground">Confiança</dt><dd className="text-right">{pending.preview.confidence}%</dd>
                <dt className="text-muted-foreground">Sinal recebido</dt><dd className="text-right">{time(pending.preview.signalAt)}</dd>
              </dl>
              <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                Estratégia (para o relatório)
                <select
                  value={pendingStrategy}
                  onChange={(event) => setPendingStrategy(event.target.value)}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                  aria-label="Estratégia da simulação"
                >
                  {STRATEGY_OPTIONS.map((option) => (
                    <option key={option} value={option}>{option === 'manual' ? 'Manual' : option === 'cruzamento' ? 'Cruzamento de médias' : option === 'reversao' ? 'Reversão' : option === 'breakout' ? 'Breakout' : 'Pullback'}</option>
                  ))}
                </select>
              </label>
              {pendingSizing && (
                <div className="space-y-2 rounded-md border border-border p-2 text-xs">
                  <label className="flex items-center justify-between gap-2 text-muted-foreground">
                    Capital para o risco de 0,5%
                    <Input
                      type="number"
                      min={0}
                      step={100}
                      value={capital}
                      onChange={(event) => changeCapital(event.target.value)}
                      className="h-8 w-32 text-right"
                      aria-label="Capital em reais para dimensionar o risco"
                    />
                  </label>
                  <p>
                    Risco por contrato: {pendingSizing.riskPerContractBrl != null ? brl(pendingSizing.riskPerContractBrl) : '—'}
                    {' · '}orçamento do trade: {brl(pendingSizing.riskBudgetBrl)}
                    {pendingRisk != null && capital > 0 ? ` · risco total: ${brl(pendingRisk)} (${((pendingRisk / capital) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}% do capital)` : ''}
                  </p>
                  {pendingSizing.stopTooWide && (
                    <p className="text-warning">Stop acima de 0,5% do preço — a regra de risco pede revisão antes de confirmar.</p>
                  )}
                  {pendingSizing.capped && (
                    <p className="text-warning">Teto de {B3_MAX_CONTRACTS} contratos atingido; o risco fica abaixo do orçamento.</p>
                  )}
                  {!pendingSizing.stopTooWide && !pendingSizing.capped && pendingSizing.riskPerContractBrl == null && (
                    <p className="text-muted-foreground">Sem stop no sinal: 1 contrato, sem dimensionamento por risco.</p>
                  )}
                </div>
              )}
              <p className="rounded-md border border-border bg-muted/40 p-2 text-xs text-muted-foreground">
                No resultado líquido entram emolumentos B3 ({brl(B3_TRADING_COSTS.emolumentsPerContractSide[pending.asset])} por contrato/lado), IR day trade de {(B3_TRADING_COSTS.irRateDayTrade * 100).toLocaleString('pt-BR')}% sobre o ganho positivo e slippage de {B3_TRADING_COSTS.slippageTicks} tick na saída; a entrada usa o preço do sinal. O alvo e o stop exibidos são preços de referência, sem custos.
              </p>
              <p className="rounded-md border border-warning/30 bg-warning/10 p-2 text-xs text-warning">
                Nenhuma ordem é enviada à corretora. A simulação fica salva na sua conta e não altera o saldo demo em USDT.
              </p>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPending(null)} disabled={saving}>Cancelar</Button>
            <Button type="button" onClick={confirmSimulation} disabled={saving}>
              {saving ? 'Salvando…' : 'Confirmar simulação'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(closing)} onOpenChange={(isOpen) => { if (!isOpen) setClosing(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Encerrar simulação</DialogTitle>
            <DialogDescription>
              Informe o preço de saída. O resultado líquido já desconta slippage de {B3_TRADING_COSTS.slippageTicks} tick na saída, emolumentos B3 e IR day trade de {(B3_TRADING_COSTS.irRateDayTrade * 100).toLocaleString('pt-BR')}% sobre o ganho; fica registrado na sua conta.
            </DialogDescription>
          </DialogHeader>
          {closing && (
            <div className="space-y-3 text-sm">
              <p className="font-medium">
                {closing.simulation.symbol} · {closing.simulation.side === 'BUY' ? 'Compra' : 'Venda'} · {closing.simulation.contracts} contrato{closing.simulation.contracts > 1 ? 's' : ''}
              </p>
              <dl className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                <dt className="text-muted-foreground">Entrada</dt><dd className="text-right">{closing.simulation.entryPrice.toLocaleString('pt-BR')}</dd>
                <dt className="text-muted-foreground">Stop</dt><dd className="text-right">{closing.simulation.stopLoss != null ? closing.simulation.stopLoss.toLocaleString('pt-BR') : '—'}</dd>
                <dt className="text-muted-foreground">Alvo</dt><dd className="text-right">{closing.simulation.takeProfit != null ? closing.simulation.takeProfit.toLocaleString('pt-BR') : '—'}</dd>
              </dl>
              <label className="flex items-center justify-between gap-2 text-sm">
                Preço de saída
                <Input
                  type="text"
                  inputMode="decimal"
                  value={closing.exitPrice}
                  onChange={(event) => setClosing({ ...closing, exitPrice: event.target.value })}
                  className="h-8 w-36 text-right tabular-nums"
                  aria-label="Preço de saída da simulação"
                  autoFocus
                />
              </label>
              {closeResult ? (
                <div className={`space-y-1 rounded-md border p-2 text-xs ${closeResult.brl > 0 ? 'border-success/30 bg-success/10 text-success' : closeResult.brl < 0 ? 'border-destructive/30 bg-destructive/10 text-destructive' : 'border-border bg-muted text-muted-foreground'}`}>
                  <p className="font-medium">
                    {outcomeLabel[closeResult.outcome]} · {closeResult.points.toLocaleString('pt-BR')} pts · líquido {brl(closeResult.brl)}
                    {closeResult.rr != null ? ` · ${closeResult.rr > 0 ? '+' : ''}${closeResult.rr.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} R líquido` : ''}
                  </p>
                  <p className="opacity-90">
                    Bruto {brl(closeResult.grossBrl)} · emolumentos {brl(closeResult.feesBrl)} · IR {brl(closeResult.irBrl)} · preço de saída com slippage {closeResult.exitFillPrice.toLocaleString('pt-BR')}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">Informe um preço válido para ver o resultado.</p>
              )}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setClosing(null)}>Cancelar</Button>
            <Button type="button" onClick={confirmClose} disabled={!closeResult}>Confirmar resultado</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
};
