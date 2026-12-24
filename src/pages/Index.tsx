import { BybitPositionsPanel } from "@/components/BybitPositionsPanel";
import { ExchangeOverviewPanel } from "@/components/ExchangeOverviewPanel";
import { B3Panel } from "@/components/B3Panel";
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
  LazyTraderProfileSettings, LazyResearchTab,
} from "@/pages/Index.lazy";
import SmartAlerts from "@/components/SmartAlerts";
import { TradingChat } from "@/components/TradingChat";

const navigation = [
  { value: "trading", label: "Visão geral", icon: LayoutDashboard },
  { value: "robot", label: "Robô", icon: Activity },
  { value: "history", label: "Histórico", icon: Clock },
  { value: "research", label: "Pesquisa", icon: Search },
  { value: "observability", label: "Observar", icon: Gauge },
  { value: "settings", label: "Ajustes", icon: Settings },
];

const Index = () => (
  <div className="trading-workspace min-h-screen bg-background">
    <TradingChat />
    <header className="border-b border-border bg-card/70 backdrop-blur-xl">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-8 sm:py-4">
        <div className="flex min-h-9 items-center gap-3">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-gradient-to-br from-primary/25 to-accent/10 ring-1 ring-primary/30" aria-hidden="true">
            <Activity className="h-5 w-5 text-primary" />
          </span>
          <div>
            <h1 className="text-lg font-semibold leading-tight tracking-tight sm:text-xl">AI Trading</h1>
            <p className="text-[11px] leading-tight text-muted-foreground">Painel operacional · Bybit · B3 (paper)</p>
          </div>
        </div>
        {/* Status compacto: os números de saldo/posições ficam apenas no resumo da Visão geral. */}
        <SystemStatusBar />
      </div>
    </header>
    <main className="mx-auto max-w-[1440px] px-4 pb-24 pt-5 sm:px-8 sm:pt-7">
      <Tabs defaultValue="trading" className="w-full">
        <TabsList aria-label="Navegação principal" className="workspace-navigation mb-6 grid h-auto w-full grid-cols-6 gap-1 rounded-none border-b border-border bg-transparent p-0 pb-2 sm:w-fit sm:gap-2">
          {navigation.map(({ value, label, icon: Icon }) => (
            <TabsTrigger key={value} value={value} aria-label={label} className="min-h-12 min-w-0 flex-col gap-1 rounded-md px-1 py-2 text-xs text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground data-[state=active]:bg-primary/10 data-[state=active]:text-primary data-[state=active]:shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.25)] sm:min-h-11 sm:flex-row sm:gap-2 sm:px-4 sm:text-sm">
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{label}</span>
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="trading" className="space-y-5">
          {/* Único card de resumo (saldo + posições); o P&L detalhado permanece em DailyPnLSummary. */}
          <BybitPositionsPanel />
          <DailyPnLSummary />
          <details className="workspace-disclosure">
            <summary><BarChart3 className="h-4 w-4 text-primary" aria-hidden="true" />Mini índice e mini dólar (B3)<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <div className="py-5"><B3Panel /></div>
          </details>
          <details className="workspace-disclosure">
            <summary><Wallet className="h-4 w-4 text-primary" aria-hidden="true" />Corretoras e simulação<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <div className="py-5"><ExchangeOverviewPanel /></div>
          </details>
          <details className="workspace-disclosure">
            <summary><Activity className="h-4 w-4 text-primary" aria-hidden="true" />Alertas e acompanhamento<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <div className="space-y-5 py-5"><SmartAlerts /><LazyTrailingStopVisual /><LazyLiveMetricsPanel /></div>
          </details>
          <details className="workspace-disclosure">
            <summary><BarChart3 className="h-4 w-4 text-primary" aria-hidden="true" />Análise de mercado<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <div className="py-5"><LazyAdvancedAISignals /></div>
          </details>
        </TabsContent>
        <TabsContent value="robot" forceMount className="data-[state=inactive]:hidden">
          <LazyMultiAssetTrader />
          <details className="workspace-disclosure mt-5">
            <summary>Avaliação demo<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <DemoEvaluationPanel />
          </details>
        </TabsContent>
        <TabsContent value="history" className="space-y-6">
          <LazyTradeHistoryTimeline />
          <details className="workspace-disclosure">
            <summary>Desempenho<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <div className="space-y-5 py-5"><LazyPerformanceDashboard /><LazyAdvancedAnalytics /></div>
          </details>
          <details className="workspace-disclosure">
            <summary>Mais análises<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <div className="space-y-5 py-5"><LazyOrderFlowDashboard /><LazySentimentDashboard /></div>
          </details>
        </TabsContent>
        <TabsContent value="research"><LazyResearchTab /></TabsContent>
        <TabsContent value="observability" className="space-y-6">
          <ObservabilityPanel />
        </TabsContent>
        <TabsContent value="settings" className="space-y-6">
          <h2 className="text-xl font-semibold">Ajustes</h2>
          <ExchangeApiKeysPanel />
          <LazyAutoTraderSettings />
          <details className="workspace-disclosure">
            <summary>Aprendizado e perfil<ChevronDown className="disclosure-chevron ml-auto h-4 w-4" aria-hidden="true" /></summary>
            <div className="space-y-5 py-5"><LazyMLAdaptiveSettings /><LazyTraderProfileSettings /></div>
          </details>
        </TabsContent>
      </Tabs>
    </main>
  </div>
);

export default Index;
