import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { getUserId, getUserIdOrNull } from "@/lib/anonymousUser";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Slider } from "@/components/ui/slider";
import { Badge } from "@/components/ui/badge";
import { Settings, Save, ShieldCheck, Shield, Clock, Bell, Power } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";

interface Config {
  id?: string;
  min_confidence: number;
  max_position_size: number;
  max_simultaneous_positions: number;
  risk_per_trade_percentage: number;
  use_stop_loss: boolean;
  use_take_profit: boolean;
  trailing_stop_percentage: number;
  allowed_symbols: string[];
  excluded_symbols: string[];
  timeframes: string[];
  operating_hours_start: number;
  operating_hours_end: number;
  notifications_enabled: boolean;
  email_notifications: boolean;
  is_active: boolean;
}

const AutoTraderSettings = () => {
  const { toast } = useToast();
  const [config, setConfig] = useState<Config>({
    min_confidence: 85,
    max_position_size: 1000,
    max_simultaneous_positions: 5,
    risk_per_trade_percentage: 2,
    use_stop_loss: true,
    use_take_profit: true,
    trailing_stop_percentage: 5, // Aumentar para 5% por padrão
    allowed_symbols: ['BTC/USD', 'ETH/USD'],
    excluded_symbols: [],
    timeframes: ['1h', '4h'],
    operating_hours_start: 0,
    operating_hours_end: 24,
    notifications_enabled: true,
    email_notifications: false,
    is_active: false,
  });

  const { data: savedConfig, refetch } = useQuery({
    queryKey: ['auto-trader-config'],
    queryFn: async () => {
      const userId = await getUserId();
      const { data, error } = await supabase
        .from('auto_trader_config')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();

      if (error && error.code !== 'PGRST116') throw error;
      return data;
    },
  });

  useEffect(() => {
    if (savedConfig) {
      setConfig(savedConfig as unknown as Config);
    }
  }, [savedConfig]);

  const saveConfig = async () => {
    try {
      const userId = await getUserIdOrNull();
      if (!userId) {
        toast({
          title: "💾 Configuração local",
          description: "Entre na sua conta para salvar no Supabase.",
        });
        return;
      }

      if (savedConfig?.id) {
        const { error } = await supabase
          .from('auto_trader_config')
          .update(config)
          .eq('id', savedConfig.id);

        if (error) throw error;
      } else {
        const { error } = await supabase
          .from('auto_trader_config')
          .insert([{ ...config, user_id: userId }]);

        if (error) throw error;
      }

      toast({
        title: "✅ Configurações salvas",
        description: "As configurações do Auto Trader foram atualizadas",
      });

      refetch();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      toast({
        title: "❌ Erro ao salvar",
        description: message,
        variant: "destructive",
      });
    }
  };

  const sectionClass = "rounded-xl border border-border/70 bg-background/30 p-4";
  const sectionTitleClass = "mb-4 flex items-center gap-2.5 text-sm font-semibold";
  const iconChipClass = "grid h-7 w-7 shrink-0 place-items-center rounded-lg";
  const switchRowClass = "flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-card/50 p-3";

  return (
    <Card className="p-5 sm:p-6">
      <div className="mb-6 flex items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20" aria-hidden="true">
          <Settings className="h-5 w-5" />
        </span>
        <div>
          <h3 className="text-xl font-semibold tracking-tight sm:text-2xl">Configurações do Auto Trader</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">Risco, proteção, horários e notificações do robô.</p>
        </div>
      </div>

      <div className="space-y-4">
        {/* Gerenciamento de Risco */}
        <section className={sectionClass}>
          <h4 className={sectionTitleClass}>
            <span className={`${iconChipClass} bg-primary/10 text-primary`} aria-hidden="true">
              <ShieldCheck className="h-4 w-4" />
            </span>
            Gerenciamento de Risco
            <Badge variant="outline" className="ml-auto border-primary/40 bg-primary/10 text-primary">Essencial</Badge>
          </h4>

          <div className="space-y-4">
            <div>
              <Label>Confiança Mínima (%)</Label>
              <div className="mt-1.5 flex items-center gap-4">
                <Slider
                  aria-label="Confiança Mínima (%)"
                  value={[config.min_confidence]}
                  onValueChange={([value]) => setConfig({ ...config, min_confidence: value })}
                  min={50}
                  max={100}
                  step={5}
                  className="flex-1"
                />
                <Input
                  aria-label="Confiança Mínima (%)"
                  type="number"
                  value={config.min_confidence}
                  onChange={(e) => setConfig({ ...config, min_confidence: parseInt(e.target.value) })}
                  className="w-20 font-mono tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <Label>Tamanho Máximo da Posição ($)</Label>
                <Input
                  aria-label="Tamanho Máximo da Posição ($)"
                  type="number"
                  value={config.max_position_size}
                  onChange={(e) => setConfig({ ...config, max_position_size: parseFloat(e.target.value) })}
                  className="mt-1.5 font-mono tabular-nums"
                />
              </div>
              <div>
                <Label>Máximo de Posições Simultâneas</Label>
                <Input
                  aria-label="Máximo de Posições Simultâneas"
                  type="number"
                  value={config.max_simultaneous_positions}
                  onChange={(e) => setConfig({ ...config, max_simultaneous_positions: parseInt(e.target.value) })}
                  className="mt-1.5 font-mono tabular-nums"
                />
              </div>
            </div>

            <div>
              <Label>Risco por Trade (%)</Label>
              <div className="mt-1.5 flex items-center gap-4">
                <Slider
                  aria-label="Risco por Trade (%)"
                  value={[config.risk_per_trade_percentage]}
                  onValueChange={([value]) => setConfig({ ...config, risk_per_trade_percentage: value })}
                  min={0.5}
                  max={10}
                  step={0.5}
                  className="flex-1"
                />
                <Input
                  aria-label="Risco por Trade (%)"
                  type="number"
                  value={config.risk_per_trade_percentage}
                  onChange={(e) => setConfig({ ...config, risk_per_trade_percentage: parseFloat(e.target.value) })}
                  className="w-20 font-mono tabular-nums"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Stop Loss e Take Profit */}
        <section className={sectionClass}>
          <h4 className={sectionTitleClass}>
            <span className={`${iconChipClass} bg-success/10 text-success`} aria-hidden="true">
              <Shield className="h-4 w-4" />
            </span>
            Proteção de Posições
          </h4>
          <div className="space-y-3">
            <div className={switchRowClass}>
              <div>
                <Label>Usar Stop Loss</Label>
                <p className="mt-1 text-xs text-muted-foreground">Fecha automaticamente em perda</p>
              </div>
              <Switch
                aria-label="Usar Stop Loss"
                checked={config.use_stop_loss}
                onCheckedChange={(checked) => setConfig({ ...config, use_stop_loss: checked })}
              />
            </div>

            <div className={switchRowClass}>
              <div>
                <Label>Usar Take Profit</Label>
                <p className="mt-1 text-xs text-muted-foreground">Fecha automaticamente em lucro</p>
              </div>
              <Switch
                aria-label="Usar Take Profit"
                checked={config.use_take_profit}
                onCheckedChange={(checked) => setConfig({ ...config, use_take_profit: checked })}
              />
            </div>

            <div className="pt-1">
              <Label>Trailing Stop (%)</Label>
              <Input
                aria-label="Trailing Stop (%)"
                type="number"
                value={config.trailing_stop_percentage}
                onChange={(e) => setConfig({ ...config, trailing_stop_percentage: parseFloat(e.target.value) })}
                className="mt-1.5 font-mono tabular-nums"
              />
            </div>
          </div>
        </section>

        {/* Horário de Operação */}
        <section className={sectionClass}>
          <h4 className={sectionTitleClass}>
            <span className={`${iconChipClass} bg-accent/10 text-accent`} aria-hidden="true">
              <Clock className="h-4 w-4" />
            </span>
            Horário de Operação
          </h4>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Início (hora)</Label>
              <Input
                aria-label="Início (hora)"
                type="number"
                min={0}
                max={23}
                value={config.operating_hours_start}
                onChange={(e) => setConfig({ ...config, operating_hours_start: parseInt(e.target.value) })}
                className="mt-1.5 font-mono tabular-nums"
              />
            </div>
            <div>
              <Label>Fim (hora)</Label>
              <Input
                aria-label="Fim (hora)"
                type="number"
                min={0}
                max={24}
                value={config.operating_hours_end}
                onChange={(e) => setConfig({ ...config, operating_hours_end: parseInt(e.target.value) })}
                className="mt-1.5 font-mono tabular-nums"
              />
            </div>
          </div>
        </section>

        {/* Notificações */}
        <section className={sectionClass}>
          <h4 className={sectionTitleClass}>
            <span className={`${iconChipClass} bg-warning/10 text-warning`} aria-hidden="true">
              <Bell className="h-4 w-4" />
            </span>
            Notificações
          </h4>
          <div className="space-y-3">
            <div className={switchRowClass}>
              <Label>Notificações Ativadas</Label>
              <Switch
                aria-label="Notificações Ativadas"
                checked={config.notifications_enabled}
                onCheckedChange={(checked) => setConfig({ ...config, notifications_enabled: checked })}
              />
            </div>
            <div className={switchRowClass}>
              <Label>Notificações por Email</Label>
              <Switch
                aria-label="Notificações por Email"
                checked={config.email_notifications}
                onCheckedChange={(checked) => setConfig({ ...config, email_notifications: checked })}
              />
            </div>
          </div>
        </section>

        {/* Status */}
        <section
          className={`flex items-center justify-between gap-3 rounded-xl border p-4 transition-colors ${
            config.is_active ? "border-primary/35 bg-primary/[0.06]" : "border-border/70 bg-background/30"
          }`}
        >
          <div className="flex items-center gap-3">
            <span
              className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${
                config.is_active ? "bg-primary/15 text-primary" : "bg-secondary text-muted-foreground"
              }`}
              aria-hidden="true"
            >
              <Power className="h-4 w-4" />
            </span>
            <div>
              <Label>Status do Auto Trader</Label>
              <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className={`h-1.5 w-1.5 rounded-full ${config.is_active ? "bg-primary" : "bg-muted-foreground/60"}`} aria-hidden="true" />
                {config.is_active ? 'Sistema ativo e operando' : 'Sistema pausado'}
              </p>
            </div>
          </div>
          <Switch
            aria-label="Status do Auto Trader"
            checked={config.is_active}
            onCheckedChange={(checked) => setConfig({ ...config, is_active: checked })}
          />
        </section>

        <Button onClick={saveConfig} className="w-full" size="lg">
          <Save className="w-4 h-4 mr-2" />
          Salvar Configurações
        </Button>
      </div>
    </Card>
  );
};

export { AutoTraderSettings };
export default AutoTraderSettings;