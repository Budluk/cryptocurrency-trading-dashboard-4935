import { memo } from "react";
import { usePositions } from "@/contexts/PositionsContext";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { getUserId } from "@/lib/anonymousUser";
import { Brain, Wifi, WifiOff, Zap } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

type StatusTone = "ok" | "warn" | "off";

const DOT_TONE: Record<StatusTone, string> = {
  ok: "bg-success shadow-[0_0_8px_hsl(var(--success)/0.9)]",
  warn: "bg-warning shadow-[0_0_8px_hsl(var(--warning)/0.8)]",
  off: "bg-muted-foreground/50",
};

const chipClass =
  "flex min-h-8 items-center gap-1.5 rounded-full bg-secondary/50 px-2.5 transition-colors hover:bg-secondary";

export const SystemStatusBar = memo(() => {
  const { openPositions, closedPositions } = usePositions();

  // Fetch ML config status
  const { data: mlConfig } = useQuery({
    queryKey: ['ml-status-bar'],
    queryFn: async () => {
      const userId = await getUserId();
      const { data } = await supabase
        .from('ml_adaptive_config')
        .select('is_enabled, confidence_score, trades_analyzed, last_analysis_at')
        .eq('user_id', userId)
        .maybeSingle();
      return data;
    },
    staleTime: 30000,
    refetchInterval: 60000,
  });

  // Fetch auto trader config
  const { data: autoTraderConfig } = useQuery({
    queryKey: ['auto-trader-status-bar'],
    queryFn: async () => {
      const userId = await getUserId();
      const { data } = await supabase
        .from('auto_trader_config')
        .select('is_active, trader_is_running, last_activity_at')
        .eq('user_id', userId)
        .maybeSingle();
      return data;
    },
    staleTime: 30000,
    refetchInterval: 60000,
  });

  const getMLStatus = (): { status: string; label: string; color: string; tone: StatusTone } => {
    if (!mlConfig) return { status: 'inactive', label: 'ML Inativo', color: 'text-muted-foreground', tone: 'off' };
    if (mlConfig.is_enabled && mlConfig.confidence_score >= 70) {
      return { status: 'active', label: `ML ${mlConfig.confidence_score.toFixed(0)}%`, color: 'text-success', tone: 'ok' };
    }
    if (mlConfig.is_enabled) {
      return { status: 'training', label: 'ML Treinando', color: 'text-warning', tone: 'warn' };
    }
    return { status: 'inactive', label: 'ML Inativo', color: 'text-muted-foreground', tone: 'off' };
  };

  const getAutoTraderStatus = (): { status: string; label: string; color: string; tone: StatusTone } => {
    if (!autoTraderConfig) return { status: 'stopped', label: 'Auto OFF', color: 'text-muted-foreground', tone: 'off' };
    if (autoTraderConfig.trader_is_running && autoTraderConfig.is_active) {
      return { status: 'running', label: 'Auto ON', color: 'text-success', tone: 'ok' };
    }
    if (autoTraderConfig.is_active) {
      return { status: 'paused', label: 'Auto Pausado', color: 'text-warning', tone: 'warn' };
    }
    return { status: 'stopped', label: 'Auto OFF', color: 'text-muted-foreground', tone: 'off' };
  };

  const getBybitStatus = (): { status: string; label: string; color: string; tone: StatusTone } => {
    // Consider connected if we have positions or recent activity
    if (openPositions.length > 0 || closedPositions.length > 0) {
      return { status: 'connected', label: 'Bybit', color: 'text-success', tone: 'ok' };
    }
    return { status: 'disconnected', label: 'Bybit', color: 'text-warning', tone: 'warn' };
  };

  const mlStatus = getMLStatus();
  const autoStatus = getAutoTraderStatus();
  const bybitStatus = getBybitStatus();

  // Apenas estado de conexão/serviços: contadores e P&L são exibidos no resumo da Visão geral.
  return (
    <TooltipProvider>
      <div
        role="status"
        aria-label="Status do sistema"
        className="flex min-h-9 flex-wrap items-center justify-end gap-1 rounded-full border border-border/70 bg-card/70 p-1 text-xs shadow-[inset_0_1px_0_hsl(0_0%_100%/0.04)] backdrop-blur"
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <div className={chipClass}>
              <span className={`h-1.5 w-1.5 rounded-full ${DOT_TONE[bybitStatus.tone]}`} aria-hidden="true" />
              {bybitStatus.status === 'connected' ? (
                <Wifi className={`h-3.5 w-3.5 ${bybitStatus.color}`} aria-hidden="true" />
              ) : (
                <WifiOff className={`h-3.5 w-3.5 ${bybitStatus.color}`} aria-hidden="true" />
              )}
              <span className="font-medium text-foreground/90">{bybitStatus.label}</span>
            </div>
          </TooltipTrigger>
          <TooltipContent>
            <p>Status da conexão com Bybit</p>
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <div className={chipClass}>
              <span className={`h-1.5 w-1.5 rounded-full ${DOT_TONE[mlStatus.tone]}`} aria-hidden="true" />
              <Brain className={`h-3.5 w-3.5 ${mlStatus.color}`} aria-hidden="true" />
              <span className="font-medium text-foreground/90">{mlStatus.label}</span>
            </div>
          </TooltipTrigger>
          <TooltipContent>
            <p>IA Adaptativa: {mlConfig?.trades_analyzed || 0} trades analisados</p>
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <div className={chipClass}>
              <span className={`h-1.5 w-1.5 rounded-full ${DOT_TONE[autoStatus.tone]}`} aria-hidden="true" />
              <Zap className={`h-3.5 w-3.5 ${autoStatus.color}`} aria-hidden="true" />
              <span className="font-medium text-foreground/90">{autoStatus.label}</span>
            </div>
          </TooltipTrigger>
          <TooltipContent>
            <p>Auto Trader: {autoStatus.status === 'running' ? 'Executando' : 'Parado'}</p>
          </TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  );
});

SystemStatusBar.displayName = 'SystemStatusBar';
