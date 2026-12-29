import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { B3_ASSETS, activeContract, type B3Asset } from '@/lib/b3Contracts';
import {
  fetchB3Quotes, formatB3Price, formatB3Variation, quoteFreshnessLabel,
} from '@/lib/b3MarketData';
import {
  B3_ACTIVE_STATUSES, B3_REAL_MODE_LABELS, B3_REAL_STATUS_LABELS, EMPTY_B3_BRIDGE_STATUS,
  b3BridgeReadiness, b3ManualTicket, b3RealOrderGate, b3RealOrderResult, b3RealSessionHint,
  b3RealOrderSideLabel, isB3RealOrdersUnavailable,
  type B3BridgeStatus, type B3RealOrder, type B3RealOrderDraft, type B3RealOrderMode,
  type B3RealOrderStatus,
} from '@/lib/b3RealOrders';
import {
  cancelB3RealOrder, closeB3RealOrder, createB3RealOrder, fetchB3BridgeStatus,
  listB3RealOrders, registerB3ManualFill, b3RealOrderErrorMessage,
} from '@/lib/b3RealOrdersRemote';
import {
  AlertTriangle, ClipboardCopy, RefreshCw, ShieldAlert, Send, XCircle, CheckCircle2,
} from 'lucide-react';

type Props = {
  /** Capital em reais informado no painel B3 (usado no risco de 0,5% por trade). */
  capital: number;
};

type PendingAction =
  | { kind: 'fill'; order: B3RealOrder }
  | { kind: 'close'; order: B3RealOrder }
  | null;

const brl = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value) ? '—' : value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pts = (value: number) => value.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const when = (iso: string | null) => {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};
const parsePrice = (raw: string): number | null => {
  const normalized = raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.') : raw;
  const value = Number(normalized);
  return Number.isFinite(value) && value > 0 ? value : null;
};
const isActive = (status: B3RealOrderStatus) => B3_ACTIVE_STATUSES.includes(status);

const statusTone = (status: B3RealOrderStatus): string => {
  if (status === 'rejected' || status === 'failed' || status === 'expired') return 'border-destructive/60 text-destructive';
  if (status === 'open' || status === 'filled' || status === 'sent' || status === 'partially_filled') return 'border-primary/60 text-primary';
  if (status === 'manual_pending' || status === 'pending_send' || status === 'sending') return 'border-warning/60 text-warning';
  if (status === 'closed') return 'border-border text-muted-foreground';
  return 'border-border text-foreground';
};

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // segue para o fallback
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Ordens reais B3 (WIN/WDO), embutidas no painel B3.
 *
 * Duas trilhas, ambas desligadas por padrão e com confirmação explícita:
 * - ProfitDLL: só habilita se o bridge local reportar B3_REAL_TRADING=true,
 *   DLL conectada e roteamento ativo; o envio é feito pelo bridge.
 * - Assistido manual: o app monta o ticket; você envia no Profit Pro e
 *   registra execução e saída aqui.
 * Nenhuma senha ou chave é pedida ou exibida neste componente.
 */
export function B3RealOrders({ capital }: Props) {
  const { toast } = useToast();
  const [now, setNow] = useState(() => new Date());
  const [bridge, setBridge] = useState<B3BridgeStatus>({ ...EMPTY_B3_BRIDGE_STATUS });
  const [orders, setOrders] = useState<B3RealOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [migrationMissing, setMigrationMissing] = useState(false);
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const migrationMissingRef = useRef(false);
  const lastOrdersCheckRef = useRef(0);

  const [mode, setMode] = useState<B3RealOrderMode>('manual');
  const [asset, setAsset] = useState<B3Asset>('WIN');
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY');
  const [orderType, setOrderType] = useState<'LIMIT' | 'MARKET'>('LIMIT');
  const [entryRaw, setEntryRaw] = useState('');
  const [stopRaw, setStopRaw] = useState('');
  const [targetRaw, setTargetRaw] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewDraft, setReviewDraft] = useState<B3RealOrderDraft | null>(null);
  const [ackChecked, setAckChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [actionPriceRaw, setActionPriceRaw] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [cancelBusyId, setCancelBusyId] = useState<string | null>(null);

  const contract = activeContract(asset, now);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const refreshBridge = useCallback(async () => {
    setBridgeBusy(true);
    try {
      setBridge(await fetchB3BridgeStatus());
    } finally {
      setBridgeBusy(false);
    }
  }, []);

  const refreshOrders = useCallback(async () => {
    lastOrdersCheckRef.current = Date.now();
    try {
      const rows = await listB3RealOrders();
      migrationMissingRef.current = false;
      setMigrationMissing(false);
      setOrders(rows);
      setLoadError(null);
    } catch (error) {
      const missing = isB3RealOrdersUnavailable(error);
      migrationMissingRef.current = missing;
      setMigrationMissing(missing);
      setLoadError(b3RealOrderErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshBridge();
    void refreshOrders();
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refreshBridge();
      // Sem a migration das ordens reais, não insiste a cada 20 s (evita 404 em série).
      if (migrationMissingRef.current && Date.now() - lastOrdersCheckRef.current < 5 * 60_000) return;
      void refreshOrders();
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [refreshBridge, refreshOrders]);

  // Cotação ao vivo do contrato selecionado (mesma query dos gráficos: cache compartilhado).
  const quotesQuery = useQuery({
    queryKey: ['b3-profit-quotes'],
    queryFn: fetchB3Quotes,
    staleTime: 4_000,
    refetchInterval: 10_000,
    retry: 1,
  });

  useEffect(() => {
    // Troca de ativo: o contrato vigente muda; limpa preços para evitar tick inválido.
    setEntryRaw('');
    setStopRaw('');
    setTargetRaw('');
  }, [asset]);

  const readiness = useMemo(() => b3BridgeReadiness(bridge, now), [bridge, now]);
  const dllAvailable = readiness.ready;

  const liveQuote = useMemo(
    () => (contract ? (quotesQuery.data ?? []).find((quote) => quote.symbol === contract) : undefined),
    [contract, quotesQuery.data],
  );
  const liveFreshness = liveQuote ? quoteFreshnessLabel(liveQuote.updatedAt, now.getTime()) : null;
  const liveBridgeActive = liveFreshness === 'bridge ativo';
  const useLivePrice = () => {
    if (!liveQuote) return;
    setEntryRaw(String(liveQuote.price));
    setFormError(null);
  };

  useEffect(() => {
    if (mode === 'profitdll' && !dllAvailable) {
      setMode('manual');
      setOrderType('LIMIT');
    }
  }, [mode, dllAvailable]);

  const draft: B3RealOrderDraft | null = useMemo(() => {
    const entryPrice = parsePrice(entryRaw);
    const stopLoss = parsePrice(stopRaw);
    if (entryPrice == null || stopLoss == null) return null;
    const takeProfit = targetRaw.trim() ? parsePrice(targetRaw) : null;
    return {
      asset,
      symbol: contract ?? '',
      side,
      mode,
      orderType: mode === 'profitdll' ? orderType : 'LIMIT',
      entryPrice,
      stopLoss,
      takeProfit,
      capital,
    };
  }, [asset, capital, contract, entryRaw, mode, orderType, side, stopRaw, targetRaw]);

  const gate = useMemo(() => (draft ? b3RealOrderGate(draft, now, bridge) : null), [bridge, draft, now]);
  const activeOrder = useMemo(() => orders.find((order) => isActive(order.status)) ?? null, [orders]);
  const simulated = useMemo(() => {
    if (!draft || !draft.takeProfit) return null;
    return b3RealOrderResult({ asset: draft.asset, side: draft.side, contracts: 1, entryPrice: draft.entryPrice, avgFillPrice: null }, draft.takeProfit);
  }, [draft]);

  const openReview = () => {
    if (!draft) {
      setFormError('Informe entrada e stop loss para continuar.');
      return;
    }
    if (gate && !gate.allowed) {
      setFormError(gate.reason);
      return;
    }
    if (activeOrder) {
      setFormError('Já existe uma ordem real aberta. Encerre ou cancele antes de abrir outra (1 contrato por vez).');
      return;
    }
    setFormError(null);
    setReviewDraft(draft);
    setAckChecked(false);
    setReviewOpen(true);
  };

  const confirmOrder = async () => {
    if (!reviewDraft || !ackChecked || submitting) return;
    const recheck = b3RealOrderGate(reviewDraft, new Date(), bridge);
    if (!recheck.allowed) {
      setReviewOpen(false);
      setFormError(recheck.reason);
      return;
    }
    setSubmitting(true);
    try {
      const created = await createB3RealOrder(reviewDraft);
      setOrders((prev) => [created, ...prev.filter((order) => order.id !== created.id)]);
      setReviewOpen(false);
      setReviewDraft(null);
      setEntryRaw('');
      setStopRaw('');
      setTargetRaw('');
      toast({
        title: created.mode === 'profitdll' ? 'Ordem real enviada para a fila do bridge' : 'Ticket manual registrado',
        description: created.mode === 'profitdll'
          ? 'O bridge local vai enviar a ordem à corretora se o roteamento continuar ativo.'
          : 'Envie a ordem no Profit Pro e registre a execução aqui.',
      });
    } catch (error) {
      setReviewOpen(false);
      setFormError(b3RealOrderErrorMessage(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyTicket = async (order: B3RealOrder) => {
    const ok = await copyText(b3ManualTicket(order));
    if (ok) toast({ title: 'Ticket copiado', description: 'Cole no Profit Pro e confira todos os campos antes de enviar.' });
    else toast({ title: 'Não foi possível copiar', description: 'Copie os dados do ticket manualmente.', variant: 'destructive' });
  };

  const openAction = (kind: 'fill' | 'close', order: B3RealOrder) => {
    setPendingAction({ kind, order });
    setActionPriceRaw('');
    setActionError(null);
  };

  const submitAction = async () => {
    if (!pendingAction || actionBusy) return;
    const price = parsePrice(actionPriceRaw);
    if (price == null) {
      setActionError('Informe um preço válido (maior que zero).');
      return;
    }
    setActionBusy(true);
    setActionError(null);
    try {
      const updated = pendingAction.kind === 'fill'
        ? await registerB3ManualFill(pendingAction.order.id, price)
        : await closeB3RealOrder(pendingAction.order.id, price);
      setOrders((prev) => prev.map((order) => (order.id === updated.id ? updated : order)));
      setPendingAction(null);
      toast({
        title: pendingAction.kind === 'fill' ? 'Execução registrada' : 'Saída registrada',
        description: pendingAction.kind === 'fill'
          ? 'Posição marcada como aberta. Cadastre o stop no Profit Pro e registre a saída ao encerrar.'
          : `Resultado bruto de referência: ${brl(updated.resultBrl)}.`,
      });
    } catch (error) {
      setActionError(b3RealOrderErrorMessage(error));
    } finally {
      setActionBusy(false);
    }
  };

  const handleCancel = async (order: B3RealOrder) => {
    if (cancelBusyId) return;
    setCancelBusyId(order.id);
    try {
      const updated = await cancelB3RealOrder(order.id);
      setOrders((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      toast({
        title: updated.status === 'cancel_pending' ? 'Cancelamento solicitado ao bridge' : 'Ordem cancelada',
        description: updated.status === 'cancel_pending'
          ? 'O bridge vai pedir o cancelamento à corretora; acompanhe o status.'
          : undefined,
      });
    } catch (error) {
      toast({ title: 'Não foi possível cancelar', description: b3RealOrderErrorMessage(error), variant: 'destructive' });
    } finally {
      setCancelBusyId(null);
    }
  };

  const bridgeTone = readiness.ready
    ? 'border-primary/60 text-primary'
    : bridge.updatedAt
      ? 'border-warning/60 text-warning'
      : 'border-border text-muted-foreground';

  return (
    <section aria-label="Ordens reais B3" className="space-y-4 rounded-lg border border-destructive/40 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            <ShieldAlert aria-hidden="true" className="h-4 w-4 shrink-0 text-destructive" />
            Ordens reais (WIN/WDO)
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Dinheiro de verdade. Desligado por padrão: só envia pela ProfitDLL com opt-in no bridge local e roteamento ativo; ou você envia manualmente no Profit Pro e registra aqui. Nenhuma senha ou chave é pedida neste painel.
          </p>
        </div>
        <Badge variant="outline" className={`shrink-0 ${bridgeTone}`}>
          {dllAvailable ? 'Bridge pronto' : bridge.updatedAt ? 'Bridge sem roteamento' : 'Bridge sem status'}
        </Badge>
      </div>

      <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs leading-relaxed">
        <p className="flex items-start gap-2">
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <span>
            <strong>Risco:</strong> ordens reais podem perder dinheiro; <strong>não há garantia de lucro nem de “não levar loss”</strong>. Teste antes no simulador do Profit Pro. Travas: 1 contrato, sem martingale, stop obrigatório ≤ 0,5% do preço, risco ≤ 0,5% do capital, perda diária de 2%, pausa de 3 h após 3 perdas seguidas. O bridge só envia/cancela a entrada: a posição preenchida é gerida por você no Profit Pro (sem stop automático pelo bridge).
          </span>
        </p>
      </div>

      {/* Status do bridge local */}
      <div className="space-y-2 rounded-md border border-border p-3 text-xs" aria-label="Status da ProfitDLL no bridge local">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold">Bridge local (ProfitDLL)</span>
          <Button
            type="button" variant="ghost" size="sm" className="h-7"
            disabled={bridgeBusy}
            onClick={() => { void refreshBridge(); void refreshOrders(); }}
          >
            <RefreshCw aria-hidden="true" className={`mr-1.5 h-3.5 w-3.5 ${bridgeBusy ? 'animate-spin' : ''}`} />
            Atualizar status
          </Button>
        </div>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-4">
          <div><dt className="text-muted-foreground">Heartbeat</dt><dd>{bridge.updatedAt ? when(bridge.updatedAt) : 'nunca'}</dd></div>
          <div><dt className="text-muted-foreground">B3_REAL_TRADING</dt><dd>{bridge.realTradingEnabled ? 'ligado' : 'desligado'}</dd></div>
          <div><dt className="text-muted-foreground">ProfitDLL.dll</dt><dd>{bridge.dllLoaded ? (bridge.dllConnected ? 'conectada' : 'carregada, sem login') : 'ausente'}</dd></div>
          <div><dt className="text-muted-foreground">Roteamento</dt><dd>{bridge.routingActivated && bridge.brokerConnected ? 'ativo' : 'inativo'}</dd></div>
        </dl>
        <p className={readiness.ready ? 'text-primary' : 'text-muted-foreground'}>
          {readiness.ready
            ? `Pronto para ordens via ProfitDLL${bridge.accounts.length > 0 ? ` · conta ${bridge.accounts[0].accountId} (corretora ${bridge.accounts[0].brokerId})` : ''}.`
            : readiness.reason}
        </p>
        {bridge.message && !readiness.ready && (
          <p className="break-words text-muted-foreground">Bridge: {bridge.message}</p>
        )}
      </div>

      {/* Formulário */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-semibold">Nova ordem real</h4>
          <span className="text-xs text-muted-foreground">{b3RealSessionHint(now)}</span>
        </div>

        <div
          aria-label="Mercado ao vivo do contrato selecionado"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-secondary/30 px-3 py-2 text-xs"
        >
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="font-medium text-muted-foreground">Mercado ao vivo · {contract ?? '—'}</span>
            {liveQuote ? (
              <>
                <span className="text-sm font-semibold tabular-nums text-foreground">{formatB3Price(liveQuote.price)}</span>
                <span
                  className={`tabular-nums ${
                    (liveQuote.variationPct ?? 0) > 0
                      ? 'text-success'
                      : (liveQuote.variationPct ?? 0) < 0
                        ? 'text-destructive'
                        : 'text-muted-foreground'
                  }`}
                >
                  {formatB3Variation(liveQuote.variationPct)}
                </span>
                {liveQuote.bid != null && liveQuote.ask != null && (
                  <span className="tabular-nums text-muted-foreground">
                    Compra {formatB3Price(liveQuote.bid)} · Venda {formatB3Price(liveQuote.ask)}
                  </span>
                )}
                <span className={`inline-flex items-center gap-1 text-[11px] ${liveBridgeActive ? 'text-muted-foreground' : 'text-warning'}`}>
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full ${liveBridgeActive ? 'animate-pulse bg-success' : 'bg-warning'}`}
                  />
                  Profit Pro RTD · {liveFreshness}
                </span>
              </>
            ) : (
              <span className="text-muted-foreground">
                {quotesQuery.isLoading ? 'Carregando cotação do bridge…' : 'Sem cotação ao vivo do bridge para este contrato.'}
              </span>
            )}
          </div>
          {liveQuote && (
            <Button type="button" variant="outline" size="sm" className="h-7" onClick={useLivePrice}>
              Usar preço atual
            </Button>
          )}
        </div>

        {activeOrder && (
          <p className="rounded-md border border-warning/50 p-2 text-xs text-warning">
            Já existe uma ordem real aberta ({activeOrder.symbol} · {B3_REAL_STATUS_LABELS[activeOrder.status]}). Encerre ou cancele antes de abrir outra — 1 contrato por vez.
          </p>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-muted-foreground" htmlFor="b3-real-mode">
            Trilha
            <select
              id="b3-real-mode"
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground"
              value={mode}
              onChange={(event) => setMode(event.target.value as B3RealOrderMode)}
            >
              <option value="manual">Assistido manual (Profit Pro)</option>
              <option value="profitdll" disabled={!dllAvailable}>
                ProfitDLL (automático){dllAvailable ? '' : ' — indisponível'}
              </option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground" htmlFor="b3-real-asset">
            Ativo (contrato vigente: {contract ?? '—'})
            <select
              id="b3-real-asset"
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground"
              value={asset}
              onChange={(event) => setAsset(event.target.value as B3Asset)}
            >
              <option value="WIN">Mini índice (WIN)</option>
              <option value="WDO">Mini dólar (WDO)</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground" htmlFor="b3-real-side">
            Lado
            <select
              id="b3-real-side"
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground"
              value={side}
              onChange={(event) => setSide(event.target.value as 'BUY' | 'SELL')}
            >
              <option value="BUY">Compra</option>
              <option value="SELL">Venda</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground" htmlFor="b3-real-type">
            Tipo (1 contrato)
            <select
              id="b3-real-type"
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground"
              value={mode === 'profitdll' ? orderType : 'LIMIT'}
              disabled={mode !== 'profitdll'}
              onChange={(event) => setOrderType(event.target.value as 'LIMIT' | 'MARKET')}
            >
              <option value="LIMIT">Limitada</option>
              <option value="MARKET">A mercado (só ProfitDLL)</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground" htmlFor="b3-real-entry">
            Entrada ({asset === 'WIN' ? 'múltiplo de 5 pts' : 'múltiplo de 0,5 pt'})
            <Input
              id="b3-real-entry" inputMode="decimal" value={entryRaw}
              onChange={(event) => setEntryRaw(event.target.value)}
              placeholder={asset === 'WIN' ? '58000' : '5450.5'}
              className="h-9 text-sm tabular-nums"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground" htmlFor="b3-real-stop">
            Stop loss (obrigatório)
            <Input
              id="b3-real-stop" inputMode="decimal" value={stopRaw}
              onChange={(event) => setStopRaw(event.target.value)}
              placeholder={asset === 'WIN' ? '57950' : '5449.5'}
              className="h-9 text-sm tabular-nums"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground sm:col-span-2" htmlFor="b3-real-target">
            Alvo (opcional)
            <Input
              id="b3-real-target" inputMode="decimal" value={targetRaw}
              onChange={(event) => setTargetRaw(event.target.value)}
              placeholder={asset === 'WIN' ? '58100' : '5452'}
              className="h-9 text-sm tabular-nums"
            />
          </label>
        </div>

        <dl className="grid grid-cols-2 gap-2 text-xs tabular-nums sm:grid-cols-4" aria-label="Prévia de risco da ordem real">
          <div><dt className="text-muted-foreground">Risco (1 contrato)</dt><dd>{gate?.allowed ? brl(gate.riskBrl) : '—'}</dd></div>
          <div><dt className="text-muted-foreground">Stop sobre o preço</dt><dd>{gate?.allowed ? `${(gate.stopPct * 100).toFixed(3)}%` : '—'}</dd></div>
          <div><dt className="text-muted-foreground">Alvo / risco</dt><dd>{gate?.allowed && gate.rr != null ? `${gate.rr.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} R` : '—'}</dd></div>
          <div><dt className="text-muted-foreground">Alvo em reais</dt><dd>{gate?.allowed && gate.rewardBrl != null ? brl(gate.rewardBrl) : simulated != null ? `${brl(simulated)} bruto` : '—'}</dd></div>
        </dl>
        <p className="text-[11px] text-muted-foreground">
          Capital considerado: {brl(capital)} (0,5% = {brl(capital * 0.005)} de risco máximo). O preço ao vivo acima vem do bridge local (Profit Pro RTD) e pode atrasar; confira o preço atual no Profit Pro antes de confirmar. 1 contrato por ordem, sem martingale.
        </p>
        {(formError || (gate && !gate.allowed && draft)) && (
          <p role="alert" className="text-xs text-destructive">{formError ?? (gate && !gate.allowed ? gate.reason : '')}</p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button" size="sm"
            variant={mode === 'profitdll' ? 'destructive' : 'default'}
            disabled={!draft || (gate != null && !gate.allowed) || Boolean(activeOrder)}
            onClick={openReview}
          >
            <Send aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />
            {mode === 'profitdll' ? 'Revisar e enviar ordem real' : 'Revisar ticket manual'}
          </Button>
          <span className="text-[11px] text-muted-foreground">
            {mode === 'profitdll' ? 'Envio pela ProfitDLL após confirmação com checkbox.' : 'Você envia no Profit Pro; o app só registra.'}
          </span>
        </div>
      </div>

      {/* Lista de ordens */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-semibold">Suas ordens reais</h4>
          <span className="text-xs text-muted-foreground">{orders.length} registro{orders.length === 1 ? '' : 's'}</span>
        </div>
        {loadError && (
          migrationMissing ? (
            <p role="status" className="rounded-md border border-warning/40 bg-warning/5 p-2 text-xs text-warning">
              {loadError}
            </p>
          ) : (
            <p role="alert" className="text-xs text-destructive">Não foi possível carregar as ordens reais: {loadError}</p>
          )
        )}
        {loading ? (
          <p className="text-xs text-muted-foreground">Carregando ordens reais…</p>
        ) : orders.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {migrationMissing
              ? 'As ordens reais aparecem aqui depois que a migration for aplicada no Supabase (toque em “Atualizar status”).'
              : 'Nenhuma ordem real registrada. O painel acima só cria um registro depois que você revisar e confirmar.'}
          </p>
        ) : (
          <ul className="divide-y divide-border text-xs tabular-nums">
            {orders.map((order) => (
              <li key={order.id} className="space-y-1.5 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium">
                    {b3RealOrderSideLabel(order.side)} 1 {order.symbol}
                    <span className="text-muted-foreground">· {B3_REAL_MODE_LABELS[order.mode]} · {order.orderType === 'MARKET' ? 'mercado' : 'limitada'}</span>
                  </span>
                  <Badge variant="outline" className={`shrink-0 ${statusTone(order.status)}`}>{B3_REAL_STATUS_LABELS[order.status]}</Badge>
                </div>
                <p className="text-muted-foreground">
                  Entrada {pts(order.entryPrice)} · stop {pts(order.stopLoss)}
                  {order.takeProfit != null ? ` · alvo ${pts(order.takeProfit)}` : ''} · risco {brl(order.riskBrl)}
                  {order.avgFillPrice != null ? ` · executada a ${pts(order.avgFillPrice)}` : ''}
                  {order.exitPrice != null ? ` · saída ${pts(order.exitPrice)}` : ''}
                  {order.resultBrl != null ? ` · resultado bruto ${brl(order.resultBrl)}` : ''}
                </p>
                <p className="text-muted-foreground">
                  Criada {when(order.createdAt)}
                  {order.sentAt ? ` · enviada ${when(order.sentAt)}` : ''}
                  {order.filledAt ? ` · executada ${when(order.filledAt)}` : ''}
                  {order.closedAt ? ` · encerrada ${when(order.closedAt)}` : ''}
                  {order.localOrderId != null ? ` · ID local ${order.localOrderId}` : ''}
                </p>
                {order.brokerMessage && <p className="break-words text-muted-foreground">Aviso: {order.brokerMessage}</p>}

                {order.mode === 'manual' && order.status === 'manual_pending' && (
                  <div className="space-y-1.5 rounded-md bg-muted/50 p-2">
                    <p className="whitespace-pre-line break-words text-foreground">{b3ManualTicket(order)}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => void handleCopyTicket(order)}>
                        <ClipboardCopy aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />Copiar ticket
                      </Button>
                      <Button type="button" variant="default" size="sm" className="h-7" onClick={() => openAction('fill', order)}>
                        <CheckCircle2 aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />Registrar execução
                      </Button>
                      <Button
                        type="button" variant="ghost" size="sm" className="h-7 text-destructive"
                        disabled={cancelBusyId === order.id}
                        onClick={() => void handleCancel(order)}
                      >
                        <XCircle aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />Cancelar
                      </Button>
                    </div>
                  </div>
                )}

                {((order.mode === 'profitdll' && (order.status === 'sent' || order.status === 'partially_filled')) ||
                  (order.mode === 'manual' && order.status === 'open')) && (
                  <div className="flex flex-wrap gap-2">
                    {order.mode === 'manual' && order.status === 'open' && (
                      <Button type="button" variant="default" size="sm" className="h-7" onClick={() => openAction('close', order)}>
                        <CheckCircle2 aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />Registrar saída
                      </Button>
                    )}
                    {order.mode === 'profitdll' && (order.status === 'sent' || order.status === 'partially_filled') && (
                      <Button
                        type="button" variant="outline" size="sm" className="h-7 text-destructive"
                        disabled={cancelBusyId === order.id}
                        onClick={() => void handleCancel(order)}
                      >
                        <XCircle aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />Cancelar ordem
                      </Button>
                    )}
                  </div>
                )}

                {order.mode === 'profitdll' && order.status === 'filled' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="default" size="sm" className="h-7" onClick={() => openAction('close', order)}>
                      <CheckCircle2 aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />Registrar saída
                    </Button>
                    <span className="text-muted-foreground">Posição preenchida: gerencie o stop e a saída no Profit Pro e registre o preço aqui.</span>
                  </div>
                )}

                {order.mode === 'profitdll' && order.status === 'pending_send' && (
                  <div>
                    <Button
                      type="button" variant="ghost" size="sm" className="h-7 text-destructive"
                      disabled={cancelBusyId === order.id}
                      onClick={() => void handleCancel(order)}
                    >
                      <XCircle aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />Cancelar antes do envio
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Diálogo de confirmação da ordem real */}
      <Dialog open={reviewOpen} onOpenChange={(open) => { if (!open && !submitting) { setReviewOpen(false); setReviewDraft(null); } }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle aria-hidden="true" className="h-5 w-5 shrink-0 text-destructive" />
              Confirmar ordem real — {reviewDraft ? B3_ASSETS[reviewDraft.asset].name : ''}
            </DialogTitle>
            <DialogDescription>
              {reviewDraft?.mode === 'profitdll'
                ? 'A ordem será enviada à corretora pela ProfitDLL assim que o bridge local processar a fila.'
                : 'Nada será enviado pelo app. Você lançará esta ordem manualmente no Profit Pro.'}
            </DialogDescription>
          </DialogHeader>
          {reviewDraft && (
            <div className="space-y-3 text-sm">
              <p className={`text-lg font-semibold ${reviewDraft.side === 'BUY' ? 'text-success' : 'text-destructive'}`}>
                {b3RealOrderSideLabel(reviewDraft.side)} 1 contrato · {reviewDraft.symbol} · ordem {reviewDraft.orderType === 'MARKET' ? 'a mercado' : 'limitada'}
              </p>
              <dl className="grid grid-cols-2 gap-2 tabular-nums">
                <dt className="text-muted-foreground">Entrada</dt><dd className="text-right">{pts(reviewDraft.entryPrice)}</dd>
                <dt className="text-muted-foreground">Stop loss</dt><dd className="text-right">{pts(reviewDraft.stopLoss)}</dd>
                <dt className="text-muted-foreground">Alvo</dt><dd className="text-right">{reviewDraft.takeProfit != null ? pts(reviewDraft.takeProfit) : '—'}</dd>
                <dt className="text-muted-foreground">Risco (1 contrato)</dt><dd className="text-right">{gate?.allowed ? brl(gate.riskBrl) : '—'}</dd>
                <dt className="text-muted-foreground">Capital</dt><dd className="text-right">{brl(reviewDraft.capital)}</dd>
              </dl>
              <p className="text-xs text-muted-foreground">
                {reviewDraft.mode === 'profitdll'
                  ? 'Se o roteamento cair antes do envio, a ordem fica aguardando/falha e nada é enviado. O bridge não garante preço de execução nem stop automático.'
                  : 'Copie o ticket abaixo, envie no Profit Pro com o stop cadastrado e depois registre a execução aqui.'}
              </p>
              {reviewDraft.mode === 'manual' && (
                <pre className="whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">{b3ManualTicket({ ...reviewDraft, contracts: 1 })}</pre>
              )}
              <label className="flex items-start gap-2 rounded-md border border-destructive/40 p-3 text-xs" htmlFor="b3-real-ack">
                <Checkbox
                  id="b3-real-ack"
                  checked={ackChecked}
                  onCheckedChange={(checked) => setAckChecked(checked === true)}
                  className="mt-0.5"
                />
                <span>
                  Entendo que esta é uma <strong>ordem real com dinheiro de verdade</strong>, que pode ter perda e que não há garantia de lucro. Conferi contrato, lado, preço, stop e quantidade no Profit Pro e assumo a responsabilidade pela operação.
                </span>
              </label>
            </div>
          )}
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" disabled={submitting} onClick={() => { setReviewOpen(false); setReviewDraft(null); }}>
              Voltar
            </Button>
            <Button
              type="button"
              variant={reviewDraft?.mode === 'profitdll' ? 'destructive' : 'default'}
              disabled={!ackChecked || submitting}
              onClick={() => void confirmOrder()}
            >
              {submitting
                ? 'Registrando…'
                : reviewDraft?.mode === 'profitdll'
                  ? 'Confirmar e enviar ordem real'
                  : 'Confirmar ticket manual'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Diálogo de execução / saída */}
      <Dialog open={Boolean(pendingAction)} onOpenChange={(open) => { if (!open && !actionBusy) setPendingAction(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {pendingAction?.kind === 'fill' ? 'Registrar execução no Profit Pro' : 'Registrar saída da posição'}
            </DialogTitle>
            <DialogDescription>
              {pendingAction?.kind === 'fill'
                ? `Informe o preço em que a ordem ${pendingAction?.order.symbol ?? ''} foi executada. Use o preço real do extrato/Profit Pro.`
                : `Informe o preço em que a posição ${pendingAction?.order.symbol ?? ''} foi encerrada. O resultado bruto de referência é calculado no servidor (sem emolumentos/IR).`}
            </DialogDescription>
          </DialogHeader>
          {pendingAction && (
            <div className="space-y-3 text-sm">
              <p className="text-xs text-muted-foreground">
                {b3RealOrderSideLabel(pendingAction.order.side)} 1 {pendingAction.order.symbol} · entrada {pts(pendingAction.order.avgFillPrice ?? pendingAction.order.entryPrice)} · stop {pts(pendingAction.order.stopLoss)}
                {pendingAction.order.takeProfit != null ? ` · alvo ${pts(pendingAction.order.takeProfit)}` : ''}
              </p>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground" htmlFor="b3-real-action-price">
                {pendingAction.kind === 'fill' ? 'Preço de execução' : 'Preço de saída'}
                <Input
                  id="b3-real-action-price" inputMode="decimal" value={actionPriceRaw}
                  onChange={(event) => setActionPriceRaw(event.target.value)}
                  placeholder={pendingAction.order.asset === 'WIN' ? '58000' : '5450.5'}
                  className="h-9 text-sm tabular-nums"
                />
              </label>
              {actionError && <p role="alert" className="text-xs text-destructive">{actionError}</p>}
            </div>
          )}
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" disabled={actionBusy} onClick={() => setPendingAction(null)}>Cancelar</Button>
            <Button type="button" disabled={actionBusy} onClick={() => void submitAction()}>
              {actionBusy ? 'Salvando…' : pendingAction?.kind === 'fill' ? 'Registrar execução' : 'Registrar saída'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
