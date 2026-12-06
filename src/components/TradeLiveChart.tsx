import { useEffect, useMemo, useState, type PointerEvent } from "react";
import { Check, Copy, ExternalLink, FlaskConical, Radio, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { invokeBybit, type BybitResponse } from "@/lib/invokeBybit";
import {
  buildTradeChartStats,
  parseOpenPosition,
  parseTradeCandles,
  type TradePositionSnapshot,
} from "@/lib/tradeChart";
import { calculateTradePnl, calculateTradePnlPercent, type PnlSide } from "@/lib/tradePnl";
import { evaluateTradeRisk, knownTradeRiskChecks } from "@/lib/tradeRiskChecks";

interface KlineResponse {
  list?: unknown;
}

interface PositionResponse {
  list?: unknown;
}

export interface TradeLiveChartProps {
  symbol: string;
  side: string;
  entry?: number;
  entryEstimated?: boolean;
  stopLoss?: number;
  takeProfit?: number;
  qty?: number;
  leverage?: number;
  simulated?: boolean;
}

const REFRESH_MS = 15_000;
const INTERVALS = [
  { value: "1", label: "1m" },
  { value: "5", label: "5m" },
  { value: "15", label: "15m" },
] as const;
type ChartInterval = (typeof INTERVALS)[number]["value"];
const VIEW_W = 320;
const VIEW_H = 190;
const PAD_L = 4;
const PAD_R = 54;
const PAD_T = 8;
const PAD_B = 18;
const VOLUME_H = 28;
const VOLUME_GAP = 6;
const PRICE_H = VIEW_H - PAD_T - PAD_B - VOLUME_H - VOLUME_GAP;
const VOLUME_TOP = PAD_T + PRICE_H + VOLUME_GAP;
const VOLUME_BOTTOM = VIEW_H - PAD_B;
const DEFAULT_RR = 2.5;

function isBuySide(side: string): boolean {
  return side.toUpperCase().startsWith("B");
}

function formatPrice(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return "—";
  return value.toLocaleString("pt-BR", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
}

function formatRatio(value: number | null): string {
  return value === null || !Number.isFinite(value) ? "—" : `${value.toFixed(1)}x`;
}

function formatPercent(value: number | null): string {
  return value === null || !Number.isFinite(value) ? "—" : `${value.toFixed(2)}%`;
}

function formatTime(value: Date | null): string {
  return value ? value.toLocaleTimeString("pt-BR", { hour12: false }) : "—";
}

function formatClock(time: number): string {
  if (!Number.isFinite(time)) return "—";
  return new Date(time).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function TradeLiveChart({
  symbol,
  side,
  entry,
  entryEstimated = false,
  stopLoss,
  takeProfit,
  qty,
  leverage,
  simulated = false,
}: TradeLiveChartProps) {
  const [interval, setInterval] = useState<ChartInterval>("1");
  const [candles, setCandles] = useState<ReturnType<typeof parseTradeCandles>>([]);
  const [position, setPosition] = useState<TradePositionSnapshot | null>(null);
  const [everOpened, setEverOpened] = useState(false);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [positionError, setPositionError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => { setHoverIndex(null); }, [interval, symbol]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      const positionRequest: Promise<BybitResponse<PositionResponse>> = simulated
        ? Promise.resolve({ success: true })
        : invokeBybit<PositionResponse>("get_positions", { category: "linear", settleCoin: "USDT" });
      const [klines, positions] = await Promise.allSettled([
        invokeBybit<KlineResponse>("get_klines", { symbol, interval, limit: 40 }),
        positionRequest,
      ]);
      if (cancelled) return;

      if (klines.status === "fulfilled" && klines.value.success) {
        setCandles(parseTradeCandles(klines.value.data?.list));
        setError(null);
      } else {
        setError(klines.status === "fulfilled" ? klines.value.error ?? "Falha ao ler velas." : "Falha ao ler velas.");
      }

      if (simulated) {
        setPosition(null);
        setPositionError(null);
      } else if (positions.status === "fulfilled" && positions.value.success) {
        const found = parseOpenPosition(positions.value.data, symbol);
        setPosition(found);
        if (found) setEverOpened(true);
        setPositionError(null);
      } else {
        setPositionError(positions.status === "fulfilled" ? positions.value.error ?? "Posição não confirmada." : "Posição não confirmada.");
      }

      setUpdatedAt(new Date());
      setLoading(false);
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, REFRESH_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [symbol, interval, simulated]);

  const lastClose = candles[candles.length - 1]?.close ?? 0;
  const resolvedSide = position?.side ?? side;
  const current = position?.mark ?? lastClose;
  const entryPrice = position?.entry ?? (entry !== undefined && entry > 0 ? entry : current);
  const resolvedEstimated = !position?.entry && (entryEstimated || entry === undefined || entry <= 0);
  const stop = stopLoss && stopLoss > 0 ? stopLoss : undefined;
  const resolvedQty = position?.qty ?? qty;
  const resolvedLeverage = position?.leverage ?? leverage;
  const stats = useMemo(() => buildTradeChartStats(candles), [candles]);

  const levels = useMemo(() => {
    const buy = isBuySide(resolvedSide);
    const suggestedTarget = !takeProfit && stop && entryPrice > 0
      ? entryPrice + (buy ? 1 : -1) * Math.abs(entryPrice - stop) * DEFAULT_RR
      : takeProfit;
    const values = candles.flatMap((candle) => [candle.high, candle.low]);
    if (entryPrice > 0) values.push(entryPrice);
    if (current > 0) values.push(current);
    if (stop) values.push(stop);
    if (suggestedTarget && suggestedTarget > 0) values.push(suggestedTarget);
    if (!values.length) return null;
    const lowest = Math.min(...values);
    const highest = Math.max(...values);
    const span = highest - lowest || Math.max(highest * 0.001, 0.01);
    return {
      min: lowest - span * 0.08,
      max: highest + span * 0.08,
      target: suggestedTarget && suggestedTarget > 0 ? suggestedTarget : undefined,
    };
  }, [candles, current, entryPrice, resolvedSide, stop, takeProfit]);

  const rr = levels?.target && stop && entryPrice > 0
    ? Math.abs(levels.target - entryPrice) / Math.abs(entryPrice - stop)
    : null;
  const pnlPct = !resolvedEstimated && entryPrice > 0 && current > 0
    ? calculateTradePnlPercent(resolvedSide as PnlSide, entryPrice, current, resolvedLeverage ?? 1)
    : null;
  const pnlAbs = resolvedQty !== undefined && resolvedQty > 0 && !resolvedEstimated
    ? calculateTradePnl(resolvedSide as PnlSide, entryPrice, current, resolvedQty)
    : null;
  const distanceStop = stop && entryPrice > 0 ? Math.abs(stop - entryPrice) / entryPrice * 100 : null;
  const distanceTarget = levels?.target && entryPrice > 0 ? Math.abs(levels.target - entryPrice) / entryPrice * 100 : null;
  const riskUsd = stop && resolvedQty !== undefined && entryPrice > 0 ? Math.abs(entryPrice - stop) * resolvedQty : null;
  const riskChecks = useMemo(
    () => knownTradeRiskChecks(evaluateTradeRisk({
      entry: resolvedEstimated ? undefined : entryPrice,
      stopLoss: stop,
      takeProfit,
      leverage: resolvedLeverage,
    })),
    [resolvedEstimated, entryPrice, stop, takeProfit, resolvedLeverage],
  );

  const plotW = VIEW_W - PAD_L - PAD_R;
  const toY = (price: number) => levels
    ? PAD_T + ((levels.max - price) / (levels.max - levels.min)) * PRICE_H
    : 0;
  const toX = (index: number) => candles.length > 1
    ? PAD_L + (index + 0.5) * (plotW / candles.length)
    : PAD_L + plotW / 2;
  const candleW = Math.max(2, Math.min(8, (plotW / Math.max(candles.length, 1)) * 0.62));
  const maxVolume = Math.max(...candles.map((candle) => candle.volume), 1);
  const hovered = hoverIndex !== null ? candles[hoverIndex] ?? null : null;
  const lines = [
    { price: stop, color: "#f87171", label: "STOP" },
    { price: levels?.target, color: "#34d399", label: "ALVO" },
    { price: entryPrice > 0 ? entryPrice : undefined, color: "#60a5fa", label: "ENTRADA" },
    { price: current > 0 ? current : undefined, color: "#fbbf24", label: "AGORA" },
  ].filter((line): line is { price: number; color: string; label: string } =>
    line.price !== undefined && line.price > 0,
  );

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (!candles.length) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const viewX = ((event.clientX - rect.left) / rect.width) * VIEW_W;
    const step = plotW / candles.length;
    const index = Math.round((viewX - PAD_L) / step - 0.5);
    setHoverIndex(Math.max(0, Math.min(candles.length - 1, index)));
  };

  const copySummary = async () => {
    const ficha = [
      `${symbol} · ${resolvedSide}${simulated ? " · SIMULAÇÃO" : ""}`,
      `Regime: ${stats?.regime ?? "—"}`,
      `Entrada: ${formatPrice(entryPrice)}${resolvedEstimated ? " (estimada)" : ""}`,
      `Stop: ${formatPrice(stop)}`,
      `Alvo: ${formatPrice(levels?.target)}`,
      `R:R: ${rr !== null ? rr.toFixed(1) : "—"}`,
      `Qtd: ${resolvedQty ?? "—"}`,
      `RVOL: ${formatRatio(stats?.rvol ?? null)} · ATR: ${formatPercent(stats?.atrPct ?? null)}`,
      ...(riskChecks.length
        ? [`Limites: ${riskChecks.map((check) => `${check.label} ${check.value} ${check.tone === "ok" ? "ok" : "fora"}`).join(" · ")}`]
        : []),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(ficha);
      setCopied(true);
    } catch {
      toast.error("Não foi possível copiar a ficha da operação.");
    }
  };

  if (!simulated && everOpened && !position && !positionError) {
    return (
      <div className="mt-3 rounded-xl border border-border/60 bg-card/40 p-3 text-xs text-muted-foreground">
        <span className="font-semibold text-foreground">Operação encerrada · {symbol}</span>
        <span className="mt-1 block">A posição não está mais aberta na Bybit.</span>
      </div>
    );
  }

  return (
    <div className="mt-3 space-y-2 rounded-xl border border-primary/30 bg-card/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold">
          {simulated
            ? <FlaskConical className="h-3.5 w-3.5 text-primary" />
            : <Radio className="h-3.5 w-3.5 animate-pulse text-emerald-500" />}
          {simulated ? "Simulação ao vivo" : "Operação ao vivo"} · {symbol}
        </span>
        <span className="flex items-center gap-1">
          <Badge variant={simulated ? "secondary" : position ? "default" : "outline"} className="text-[10px]" title={positionError ?? undefined}>
            {simulated ? "Simulação" : position ? "Posição aberta" : "Plano confirmado"}
          </Badge>
          <Badge variant={isBuySide(resolvedSide) ? "default" : "secondary"} className="text-[10px]">{resolvedSide}</Badge>
          {rr !== null && <Badge variant="outline" className="text-[10px]">{resolvedEstimated ? "R:R ~" : "R:R "}{rr.toFixed(1)}</Badge>}
        </span>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] text-muted-foreground">{candles.length} velas · atualizado {formatTime(updatedAt)}</span>
        <div className="flex gap-1">
          {INTERVALS.map((item) => (
            <button key={item.value} type="button" aria-pressed={interval === item.value}
              onClick={() => setInterval(item.value)}
              className={`rounded-md border px-1.5 py-0.5 text-[10px] ${interval === item.value
                ? "border-primary bg-primary/10 text-foreground"
                : "border-border text-muted-foreground hover:border-primary/50"}`}>
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
          {error}
        </p>
      ) : (
        <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} className="h-auto w-full touch-none" role="img"
          aria-label={`Gráfico de ${symbol}, regime ${stats?.regime ?? "indefinido"}, entrada ${resolvedEstimated ? "estimada " : ""}${formatPrice(entryPrice)}, stop ${formatPrice(stop)} e alvo ${formatPrice(levels?.target)}`}
          onPointerMove={onPointerMove} onPointerLeave={() => setHoverIndex(null)}>
          {levels && lines.map((line) => (
            <g key={line.label}>
              <line x1={PAD_L} x2={PAD_L + plotW} y1={toY(line.price)} y2={toY(line.price)}
                stroke={line.color} strokeWidth={1} strokeDasharray="4 3" opacity={0.85} />
              <text x={VIEW_W - PAD_R + 4} y={toY(line.price) + 3} fill={line.color} fontSize={8}>
                {line.label} {formatPrice(line.price)}
              </text>
            </g>
          ))}
          {candles.map((candle, index) => {
            const rising = candle.close >= candle.open;
            const color = rising ? "#34d399" : "#f87171";
            const bodyTop = toY(Math.max(candle.open, candle.close));
            const bodyBottom = toY(Math.min(candle.open, candle.close));
            const volumeHeight = (candle.volume / maxVolume) * (VOLUME_BOTTOM - VOLUME_TOP);
            return (
              <g key={`${candle.time}-${index}`}>
                <rect x={toX(index) - candleW / 2} y={VOLUME_BOTTOM - volumeHeight} width={candleW}
                  height={Math.max(0.5, volumeHeight)} fill={color} opacity={0.22} />
                <line x1={toX(index)} x2={toX(index)} y1={toY(candle.high)} y2={toY(candle.low)}
                  stroke={color} strokeWidth={1} />
                <rect x={toX(index) - candleW / 2} y={bodyTop} width={candleW}
                  height={Math.max(1, bodyBottom - bodyTop)} fill={color} opacity={0.9} />
              </g>
            );
          })}
          {hovered && hoverIndex !== null && (
            <g pointerEvents="none">
              <line x1={toX(hoverIndex)} x2={toX(hoverIndex)} y1={PAD_T} y2={VOLUME_BOTTOM}
                stroke="#94a3b8" strokeWidth={0.8} strokeDasharray="2 2" />
              <circle cx={toX(hoverIndex)} cy={toY(hovered.close)} r={2.5} fill="#fbbf24" />
              <rect x={Math.max(PAD_L, Math.min(toX(hoverIndex) - 58, VIEW_W - PAD_R - 122))} y={PAD_T + 2}
                width={122} height={34} rx={4} fill="#0f172a" stroke="#334155" opacity={0.96} />
              <text x={Math.max(PAD_L, Math.min(toX(hoverIndex) - 58, VIEW_W - PAD_R - 122)) + 5} y={PAD_T + 12}
                fill="#e2e8f0" fontSize={7}>
                {formatClock(hovered.time)} · V {Math.round(hovered.volume).toLocaleString("pt-BR")}
              </text>
              <text x={Math.max(PAD_L, Math.min(toX(hoverIndex) - 58, VIEW_W - PAD_R - 122)) + 5} y={PAD_T + 21}
                fill="#e2e8f0" fontSize={7}>O {formatPrice(hovered.open)} H {formatPrice(hovered.high)}</text>
              <text x={Math.max(PAD_L, Math.min(toX(hoverIndex) - 58, VIEW_W - PAD_R - 122)) + 5} y={PAD_T + 30}
                fill="#e2e8f0" fontSize={7}>L {formatPrice(hovered.low)} C {formatPrice(hovered.close)}</text>
            </g>
          )}
          {!candles.length && (
            <text x={VIEW_W / 2} y={VIEW_H / 2} fill="currentColor" fontSize={11} textAnchor="middle">
              {loading ? "Carregando velas..." : "Sem velas disponíveis"}
            </text>
          )}
        </svg>
      )}

      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
        <Badge variant="outline" className="text-[10px]">Regime {stats?.regime ?? "—"}</Badge>
        {stats?.rvol !== null && stats?.rvol !== undefined && (
          <Badge variant={stats.rvol >= 1.5 ? "default" : "outline"} className="text-[10px]">
            RVOL {formatRatio(stats.rvol)}
          </Badge>
        )}
        {stats?.atrPct !== null && stats?.atrPct !== undefined && (
          <Badge variant="outline" className="text-[10px]">ATR {formatPercent(stats.atrPct)}</Badge>
        )}
      </div>

      {riskChecks.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[10px]" aria-label="Conformidade com os limites do robô">
          <span className="text-muted-foreground">Limites:</span>
          {riskChecks.map((check) => (
            <Badge
              key={check.id}
              variant={check.tone === "ok" ? "default" : "destructive"}
              className="gap-1 text-[10px]"
              title={`${check.label}: ${check.value} · faixa ${check.detail}`}
              aria-label={`${check.label} ${check.value}, ${check.tone === "ok" ? "dentro" : "fora"} do limite (${check.detail})`}
            >
              {check.tone === "ok"
                ? <Check className="h-3 w-3" />
                : <TriangleAlert className="h-3 w-3" />}
              {check.label} {check.value}
            </Badge>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span>Entrada{resolvedEstimated ? " (estim.)" : ""}: <strong className="text-foreground">{formatPrice(entryPrice)}</strong></span>
        <span>Stop: <strong className="text-foreground">{formatPrice(stop)}</strong></span>
        <span>Alvo: <strong className="text-foreground">{formatPrice(levels?.target)}</strong></span>
        <span>Qtd: <strong className="text-foreground">{resolvedQty ?? "—"}</strong></span>
        <span>Dist. stop: <strong className="text-foreground">{formatPercent(distanceStop)}</strong></span>
        <span>Dist. alvo: <strong className="text-foreground">{formatPercent(distanceTarget)}</strong></span>
        <span>Risco: <strong className="text-foreground">{riskUsd !== null ? `${formatPrice(riskUsd)} USDT` : "—"}</strong></span>
        <span>Timeframe: <strong className="text-foreground">{interval}m</strong></span>
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          {pnlPct === null ? (
            <span className="text-xs font-semibold text-muted-foreground">{simulated ? "PnL sim." : "PnL"} — (entrada estimada)</span>
          ) : (
            <span className={`text-xs font-semibold ${pnlPct >= 0 ? "text-emerald-500" : "text-destructive"}`}>
              {simulated ? "PnL sim." : "PnL"} {pnlPct >= 0 ? "+" : ""}{pnlPct.toFixed(2)}%{pnlAbs !== null ? ` · ${pnlAbs >= 0 ? "+" : ""}${pnlAbs.toFixed(2)} USDT` : ""}{resolvedLeverage ? ` · ${resolvedLeverage}x` : ""}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" variant="ghost" size="sm" onClick={copySummary}
            className="h-7 px-2 text-[11px]" aria-label="Copiar ficha da operação">
            {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
            {copied ? "Copiado" : "Copiar"}
          </Button>
          <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-[11px]">
            <a href={`https://www.bybit.com/trade/usdt/${encodeURIComponent(symbol)}`}
              target="_blank" rel="noopener noreferrer">
              Bybit <ExternalLink className="ml-1 h-3 w-3" />
            </a>
          </Button>
        </div>
      </div>
    </div>
  );
}
