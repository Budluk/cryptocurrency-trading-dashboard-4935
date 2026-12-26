import { BybitPositionsPanel } from "@/components/BybitPositionsPanel";
import { ExchangeOverviewPanel } from "@/components/ExchangeOverviewPanel";
import { ExchangeApiKeysPanel } from "@/components/ExchangeApiKeysPanel";
import { DemoEvaluationPanel } from "@/components/DemoEvaluationPanel";
import { DailyPnLSummary } from "@/components/DailyPnLSummary";
import { SystemStatusBar } from "@/components/SystemStatusBar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Activity, Clock, Search, Settings, LayoutDashboard, ChevronDown, BarChart3, Gauge, Wallet } from "lucide-react";
import { ObservabilityPanel } from "@/components/ObservabilityPanel";
import {
  LazyAdvancedAISignals, LazyPerformanceDashboard, LazyMultiAssetTrader,
  LazyAdvancedAnalytics, LazySentimentDashboard,
  LazyOrderFlowDashboard, LazyTrailingStopVisual, LazyLiveMetricsPanel,
  LazyTradeHistoryTimeline, LazyAutoTraderSettings, LazyMLAdaptiveSettings,
  LazyTraderProfileSettings, LazyResearchTab, LazyB3Panel,
} from "@/pages/Index.lazy";
import SmartAlerts from "@/components/SmartAlerts";
import { TradingChat } from "@/components/TradingChat";

const navigation = [
  { value: "trading", label: "Visão geral", shortLabel: "Visão", icon: LayoutDashboard },
  { value: "robot", label: "Robô", icon: Activity },
  { value: "history", label: "Histórico", icon: Clock },
  { value: "research", label: "Pesquisa", icon: Search },
  { value: "observability", label: "Observar", icon: Gauge },
  { value: "settings", label: "Ajustes", icon: Settings },
];

const Index = () => (
  <div className="trading-workspace min-h-screen bg-background">
    <TradingChat />
    <header className="relative z-10 border-b border-border/70 bg-background/75 backdrop-blur-xl md:sticky md:top-0 md:z-40">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-8 sm:py-3.5">
        <div className="flex min-h-9 items-center gap-3">
          <span
            className="relative grid h-10 w-10 place-items-center overflow-hidden rounded-xl bg-gradient-to-br from-primary/25 via-primary/10 to-accent/10 shadow-[0_10px_24px_-12px_hsl(var(--primary)/0.8)] ring-1 ring-primary/30"
            aria-hidden="true"
          >
            <span className="absolute inset-x-1.5 top-0 h-px bg-gradient-to-r from-transparent via-primary/70 to-transparent" />
            <Activity className="h-5 w-5 text-primary" />
          </span>
          <div>
            <h1 className="text-lg font-semibold leading-tight tracking-tight sm:text-xl">AI Trading</h1>
            <p className="text-[11px] leading-tight text-muted-foreground sm:text-xs">Painel operacional · Bybit · B3 (paper)</p>
          </div>
        </div>
        {/* Status compacto: os números de saldo/posições ficam apenas no resumo da Visão geral. */}
        <SystemStatusBar />
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-primary/40 to-transparent" aria-hidden="true" />
    </header>
    <main className="relative z-10 mx-auto max-w-[1440px] px-4 pb-28 pt-5 sm:px-8 sm:pt-6">
      <Tabs defaultValue="trading" className="w-full">
        <TabsList
          aria-label="Navegação principal"
          className="workspace-navigation mb-6 flex h-auto w-full grid-cols-6 items-center gap-0.5 rounded-xl border border-border/70 bg-card/70 p-1 shadow-[inset_0_1px_0_hsl(0_0%_100%/0.04),0_18px_40px_-30px_hsl(0_0%_0%/0.9)] backdrop-blur sm:mb-7 sm:w-fit sm:gap-1 sm:p-1.5"
        >
          {navigation.map(({ value, label, shortLabel, icon: Icon }) => (
            <TabsTrigger
              key={value}
              value={value}
              aria-label={label}
              className="min-h-[52px] min-w-0 flex-col gap-1 rounded-lg px-1 py-2 text-[11px] font-medium text-muted-foreground hover:bg-secondary/70 hover:text-foreground data-[state=active]:bg-primary data-[state=active]:font-semibold data-[state=active]:text-primary-foreground data-[state=active]:shadow-[0_10px_24px_-12px_hsl(var(--primary)/0.9)] data-[state=active]:hover:bg-primary data-[state=active]:hover:text-primary-foreground sm:min-h-10 sm:flex-row sm:gap-2 sm:px-4 sm:text-sm"
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              {shortLabel ? (
                <>
                  <span className="sm:hidden">{shortLabel}</span>
                  <span className="hidden sm:inline">{label}</span>
                </>
              ) : (
                <span>{label}</span>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="trading" className="space-y-5 data-[state=active]:animate-fade-in">
          {/* Único card de resumo (saldo + posições); o P&L detalhado permanece em DailyPnLSummary. */}
          <BybitPositionsPanel />
          <DailyPnLSummary />
          <details className="workspace-disclosure">
            <summary><BarChart3 className="h-4 w-4 text-primary" aria-hidden="true" />Mini índice e mini dólar (B3)<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <div><LazyB3Panel /></div>
          </details>
          <details className="workspace-disclosure">
            <summary><Wallet className="h-4 w-4 text-primary" aria-hidden="true" />Corretoras e simulação<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <div><ExchangeOverviewPanel /></div>
          </details>
          <details className="workspace-disclosure">
            <summary><Activity className="h-4 w-4 text-primary" aria-hidden="true" />Alertas e acompanhamento<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <div className="space-y-5"><SmartAlerts /><LazyTrailingStopVisual /><LazyLiveMetricsPanel /></div>
          </details>
          <details className="workspace-disclosure">
            <summary><BarChart3 className="h-4 w-4 text-primary" aria-hidden="true" />Análise de mercado<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <div><LazyAdvancedAISignals /></div>
          </details>
        </TabsContent>
        <TabsContent value="robot" forceMount className="data-[state=inactive]:hidden data-[state=active]:animate-fade-in">
          <LazyMultiAssetTrader />
          <details className="workspace-disclosure mt-5">
            <summary>Avaliação demo<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <DemoEvaluationPanel />
          </details>
        </TabsContent>
        <TabsContent value="history" className="space-y-5 data-[state=active]:animate-fade-in">
          <LazyTradeHistoryTimeline />
          <details className="workspace-disclosure">
            <summary>Desempenho<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <div className="space-y-5"><LazyPerformanceDashboard /><LazyAdvancedAnalytics /></div>
          </details>
          <details className="workspace-disclosure">
            <summary>Mais análises<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <div className="space-y-5"><LazyOrderFlowDashboard /><LazySentimentDashboard /></div>
          </details>
        </TabsContent>
        <TabsContent value="research" className="data-[state=active]:animate-fade-in"><LazyResearchTab /></TabsContent>
        <TabsContent value="observability" className="space-y-6 data-[state=active]:animate-fade-in">
          <ObservabilityPanel />
        </TabsContent>
        <TabsContent value="settings" className="space-y-6 data-[state=active]:animate-fade-in">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight">Ajustes</h2>
            <p className="mt-1 text-sm text-muted-foreground">Conexões, chaves de API e configurações do robô.</p>
          </div>
          <ExchangeApiKeysPanel />
          <LazyAutoTraderSettings />
          <details className="workspace-disclosure">
            <summary>Aprendizado e perfil<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <div className="space-y-5"><LazyMLAdaptiveSettings /><LazyTraderProfileSettings /></div>
          </details>
        </TabsContent>
      </Tabs>
    </main>
  </div>
);

export default Index;
