import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import {
  B3_ASSETS, B3Asset, activeContract, assetOf, contractExpiry, isB3SessionOpen, pointsAndValue, latestB3PreEntry,
} from '@/lib/b3Contracts';
import {
  B3_MAX_CONTRACTS, B3_PAPER_LIMITS, b3AutoCloseSimulations, b3ContractSizing, b3PaperLimits,
  b3SimulationGate, b3SimulationResult, b3SimulationStats, newSimulationId, readB3Simulations,
  writeB3Simulations, type B3PaperSimulation, type B3SimulationPreview, type B3TickLike,
} from '@/lib/b3Paper';
import {
  claimB3Signal, closeB3PaperTrade, deleteB3PaperTrade, insertB3PaperTrade, listB3PaperTrades,
} from '@/lib/b3PaperRemote';
import { signalFreshness } from '@/lib/dataFreshness';
import { B3LiveCharts } from '@/components/B3LiveCharts';
import { ArrowUpRight, ArrowDownRight, RefreshCw, FlaskConical, Wallet, PlayCircle, X, Bell, BellOff, BellRing, BarChart3 } from 'lucide-react';

type Row = { id: string; symbol: string; side: string; price: number; confidence: number; stop_loss: number | null; take_profit: number | null; created_at: string; executed: boolean };

const CAPITAL_KEY = 'b3_capital_brl';
const SOUND_KEY = 'b3_signal_sound';
const NOTIFY_KEY = 'b3_browser_notifications';
const DEFAULT_CAPITAL = 10_000;
const NO_TICKS: B3TickLike[] = [];

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const time = (s: string) => new Date(s).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const outcomeLabel: Record<string, string> = { target: 'Alvo', stop: 'Stop', manual: 'Manual' };

const readCapital = () => {
  try {
    const value = Number(localStorage.getItem(CAPITAL_KEY));
    return Number.isFinite(value) && value > 0 ? value : DEFAULT_CAPITAL;
  } catch {
    return DEFAULT_CAPITAL;
  }
};

const readSound = () => {
  try {
    return localStorage.getItem(SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
};

const notificationsSupported = () => typeof window !== 'undefined' && typeof Notification !== 'undefined';

/** O sino só fica ativo com a permissão do navegador concedida; sem permissão, ele pede ao clicar. */
const readNotifyPref = () => {
  try {
    return localStorage.getItem(NOTIFY_KEY) === 'on'
      && notificationsSupported()
      && Notification.permission === 'granted';
  } catch {
    return false;
  }
};

/** Notificação do navegador (aba em segundo plano); nunca lança nem bloqueia o aviso do painel. */
const showBrowserNotification = (title: string, body: string) => {
  try {
    if (!notificationsSupported() || Notification.permission !== 'granted') return;
    new Notification(title, { body, tag: `b3-signal-${Date.now()}` });
  } catch {
    // Notificação é opcional: sem permissão/suporte o toast e o bipe continuam.
  }
};

/** Aceita "162.735,50" ou "162735.5". */
const parsePrice = (raw: string) => {
  const normalized = raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.') : raw;
  const value = Number(normalized);
  return Number.isFinite(value) && value > 0 ? value : null;
};

/** Bipe curto e opcional; navegador pode bloquear áudio sem interação. */
const beep = () => {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const context = new Ctx();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.value = 880;
    gain.gain.value = 0.06;
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.18);
    oscillator.onended = () => void context.close();
  } catch {
    // Som é opcional: sem áudio, o toast continua avisando.
  }
};

export const B3Panel = () => {
  const { toast } = useToast();
  const [now, setNow] = useState(() => Date.now());
  // Simulações B3 ficam na conta (com espelho local), separadas do ledger demo em USDT.
  const [simulations, setSimulations] = useState<B3PaperSimulation[]>(() => readB3Simulations());
  const [pending, setPending] = useState<{ asset: B3Asset; preview: B3SimulationPreview; signalId?: string } | null>(null);
  const [closing, setClosing] = useState<{ simulation: B3PaperSimulation; exitPrice: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [capital, setCapital] = useState(readCapital);
  const [soundOn, setSoundOn] = useState(readSound);
  const [notifyOn, setNotifyOn] = useState(readNotifyPref);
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
    if (soundOn) beep();
    // Notificação do navegador só faz sentido com a aba em segundo plano;
    // com o app fechado seria preciso Web Push (servidor/VAPID), não disponível.
    if (notifyOn && typeof document !== 'undefined' && document.visibilityState !== 'visible') {
      showBrowserNotification(
        `Sinal B3 · ${B3_ASSETS[asset].name}`,
        `${newest.symbol} · ${newest.side === 'BUY' ? 'compra' : 'venda'} a ${newest.price.toLocaleString('pt-BR')} · ${newest.confidence}% · paper, sem ordem real`,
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
      toast({
        title: `Saída automática · ${outcomeLabel[close.result.outcome]}`,
        description: `${close.symbol} saiu a ${close.exitPrice.toLocaleString('pt-BR')} · ${close.result.points.toLocaleString('pt-BR')} pts · ${brl(close.result.brl)} · preço de alerta TradingView, paper, sem ordem real.`,
      });
    }
  }, [openIds, ticks, simulations, toast]);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    try { localStorage.setItem(SOUND_KEY, next ? 'on' : 'off'); } catch { /* sem storage, sem persistência */ }
  };

  const persistNotify = (next: boolean) => {
    setNotifyOn(next);
    try { localStorage.setItem(NOTIFY_KEY, next ? 'on' : 'off'); } catch { /* sem storage, sem persistência */ }
  };

  const toggleNotifications = async () => {
    if (notifyOn) {
      persistNotify(false);
      toast({ title: 'Notificações do navegador desativadas', description: 'O aviso no painel e o bipe continuam funcionando.' });
      return;
    }
    if (!notificationsSupported()) {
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
        description: 'Um sinal novo e utilizável avisa quando a aba fica em segundo plano. Com o app fechado não há envio.',
      });
    } catch {
      persistNotify(false);
      toast({ title: 'Não foi possível pedir permissão de notificação', variant: 'destructive' });
    }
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
    };
    setSimulations((prev) => prev.map((simulation) => simulation.id === closed.id ? closed : simulation));
    setClosing(null);
    if (!closing.simulation.savedToAccount) {
      toast({
        title: `Simulação encerrada · ${outcomeLabel[result.outcome]}`,
        description: `${result.points.toLocaleString('pt-BR')} pts · ${brl(result.brl)} · registro local (não sincronizado), paper, sem ordem real.`,
      });
      return;
    }
    try {
      await closeB3PaperTrade(closed.id, exitPrice, result, closedAt);
      toast({
        title: `Simulação encerrada · ${outcomeLabel[result.outcome]}`,
        description: `${result.points.toLocaleString('pt-BR')} pts · ${brl(result.brl)} · salvo na sua conta · paper, sem ordem real.`,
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
          onClick={() => { if (gate.allowed) setPending({ asset, preview: gate.preview, signalId: last?.id }); }}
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

  const stats = b3SimulationStats(simulations);
  const dayLimits = b3PaperLimits('WIN', simulations, capital, new Date(now));
  const closedSimulations = simulations.filter((simulation) => simulation.closedAt).reverse().slice(0, 5);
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
        <div className="flex items-center gap-2">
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
        <B3LiveCharts />
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{dataUpdatedAt ? `Última consulta: ${time(new Date(dataUpdatedAt).toISOString())}` : 'Sem consulta concluída'} · preço do sinal, não cotação ao vivo</span>
          <Button variant="ghost" size="sm" disabled={isFetching} onClick={() => void refetch()}><RefreshCw aria-hidden="true" className={`mr-2 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />Atualizar sinais</Button>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">{card('WIN')}{card('WDO')}</div>
        <p className="text-xs text-muted-foreground tabular-nums" aria-label="Limites do paper B3">
          Hoje (BRT): {brl(dayLimits.dailyPnlBrl)} ({dayLimits.dailyPnlPct.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}% do capital) · {dayLimits.tradesToday}/{B3_PAPER_LIMITS.maxDailyTrades} trades · {dayLimits.openPositions}/{B3_PAPER_LIMITS.maxOpenPositions} posições abertas · perda máx. {B3_PAPER_LIMITS.maxDailyLossPct}%/dia · pausa de {B3_PAPER_LIMITS.killPauseHours}h após {B3_PAPER_LIMITS.killLosses} perdas · 1 simulação aberta por ativo · sem novas simulações 10h–10h59 BRT.
        </p>
        {stats.closed > 0 && (
          <section aria-label="Resultado das simulações paper" className="space-y-2 rounded-lg border border-border p-4">
            <h3 className="text-sm font-semibold">Resultado das simulações</h3>
            <dl className="grid grid-cols-2 gap-2 text-sm tabular-nums sm:grid-cols-3">
              <div><dt className="text-xs text-muted-foreground">Encerradas</dt><dd>{stats.closed}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Acertos / erros</dt><dd>{stats.wins} / {stats.losses}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Taxa de acerto</dt><dd>{stats.winRate != null ? `${(stats.winRate * 100).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}%` : '—'}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Resultado líquido</dt><dd className={stats.netBrl > 0 ? 'text-success' : stats.netBrl < 0 ? 'text-destructive' : ''}>{brl(stats.netBrl)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Média por trade</dt><dd>{stats.avgBrl != null ? brl(stats.avgBrl) : '—'}</dd></div>
              <div><dt className="text-xs text-muted-foreground">R:R médio</dt><dd>{stats.avgRr != null ? `1 : ${stats.avgRr.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}` : '—'}</dd></div>
            </dl>
            <ul className="divide-y divide-border text-xs tabular-nums">
              {closedSimulations.map((simulation) => (
                <li key={simulation.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <span>{simulation.symbol} · {simulation.side === 'BUY' ? 'Compra' : 'Venda'} · {outcomeLabel[simulation.outcome ?? 'manual']}</span>
                  <span className={simulation.resultBrl != null && simulation.resultBrl > 0 ? 'text-success' : simulation.resultBrl != null && simulation.resultBrl < 0 ? 'text-destructive' : 'text-muted-foreground'}>
                    {simulation.entryPrice.toLocaleString('pt-BR')} → {(simulation.exitPrice ?? 0).toLocaleString('pt-BR')} · {brl(simulation.resultBrl ?? 0)}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">Resultado teórico, sem corretagem, slippage ou IR. Registro salvo na sua conta, com cópia local neste navegador.</p>
            <p className="text-xs text-muted-foreground">Saída automática: quando um alerta novo do TradingView grava um preço (tick) depois da abertura, a simulação fecha ao tocar o stop ou o alvo. É o preço do alerta, não cotação ao vivo.</p>
          </section>
        )}
        <p className="text-xs text-muted-foreground">“Simular entrada” abre a confirmação com entrada, stop, alvo e risco. A simulação fica salva na sua conta (com cópia local) e não envia ordem à corretora.</p>
        <p className="text-xs text-muted-foreground">Notificações do navegador: com o botão de sino ativado, um sinal novo e utilizável avisa quando a aba está em segundo plano. Com o app fechado não há envio; isso exigiria um serviço de push.</p>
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
              Informe o preço de saída. O resultado é teórico e fica registrado na sua conta.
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
                <p className={`rounded-md border p-2 text-xs ${closeResult.brl > 0 ? 'border-success/30 bg-success/10 text-success' : closeResult.brl < 0 ? 'border-destructive/30 bg-destructive/10 text-destructive' : 'border-border bg-muted text-muted-foreground'}`}>
                  {outcomeLabel[closeResult.outcome]} · {closeResult.points.toLocaleString('pt-BR')} pts · {brl(closeResult.brl)}
                  {closeResult.rr != null ? ` · R:R ${closeResult.rr.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}` : ''}
                </p>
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
