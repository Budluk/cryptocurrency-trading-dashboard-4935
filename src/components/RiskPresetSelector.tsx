import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sliders, Pencil } from "lucide-react";
import {
  RISK_PRESETS,
  RiskPreset,
  getCurrentPreset,
  setCurrentPreset,
  applyPreset,
  QUALITY_RISK_CONFIG,
  getPresetOverrides,
  subscribePresetOverrides,
} from "@/config/qualityRiskConfig";
import { RiskPresetEditor } from "./RiskPresetEditor";

export const RiskPresetSelector = () => {
  const [preset, setPreset] = useState<RiskPreset>('equilibrado');
  const [editing, setEditing] = useState<RiskPreset | null>(null);
  const [overrides, setOverrides] = useState(() => getPresetOverrides());

  useEffect(() => {
    setPreset(getCurrentPreset());
    const handler = () => { setPreset(getCurrentPreset()); setOverrides(getPresetOverrides()); };
    window.addEventListener('risk-preset-change', handler);
    const unsub = subscribePresetOverrides(() => setOverrides(getPresetOverrides()));
    return () => { window.removeEventListener('risk-preset-change', handler); unsub(); };
  }, []);

  const select = (p: RiskPreset) => {
    setCurrentPreset(p);
    setPreset(p);
  };

  // Preview do impacto na qualidade "high" (referência)
  const previewBase = QUALITY_RISK_CONFIG.high;
  const previewApplied = applyPreset(previewBase, preset);

  return (
    <Card className="mb-4 border-primary/20 bg-gradient-to-br from-primary/[0.07] via-card/40 to-accent/[0.06] p-5">
      <div className="mb-4 flex items-center gap-3">
        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20" aria-hidden="true">
          <Sliders className="h-4 w-4" />
        </div>
        <div>
          <h3 className="text-base font-semibold">Preset de Gestão de Risco</h3>
          <p className="text-xs text-muted-foreground">
            Ajusta SL/TP/trailing/leverage por qualidade do sinal
          </p>
        </div>
      </div>

      <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
        {(Object.keys(RISK_PRESETS) as RiskPreset[]).map((p) => {
          const meta = RISK_PRESETS[p];
          const active = p === preset;
          const isCustom = !!overrides[p] && Object.keys(overrides[p]!).length > 0;
          return (
            <div key={p} className="relative">
              <Button
                variant={active ? "default" : "outline"}
                size="sm"
                onClick={() => select(p)}
                className={`flex h-auto w-full flex-col items-start gap-0.5 whitespace-normal py-2 pl-3 pr-8 text-left ${active ? '' : 'bg-background/40'}`}
              >
                <span className="flex items-center gap-1 text-xs font-bold">
                  {meta.label}
                  {isCustom && (
                    <span className="inline-block h-1.5 w-1.5 rounded-full bg-primary" title="Personalizado" />
                  )}
                </span>
                <span className="whitespace-normal text-left text-[10px] font-normal leading-tight opacity-80">
                  {meta.description}
                </span>
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={(e) => { e.stopPropagation(); setEditing(p); }}
                className="absolute top-1 right-1 h-6 w-6 hover:bg-background/40"
                title="Editar preset"
              >
                <Pencil className="h-3 w-3" />
              </Button>
            </div>
          );
        })}
      </div>

      {editing && (
        <RiskPresetEditor
          preset={editing}
          open={!!editing}
          onOpenChange={(v) => { if (!v) setEditing(null); }}
        />
      )}

      {/* Preview do efeito (referência: qualidade HIGH) */}
      <div className="rounded-xl border border-border/70 bg-background/40 p-3">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[11px] text-muted-foreground uppercase tracking-wide">
            Efeito sobre qualidade <span className="font-bold text-foreground">HIGH</span>
          </span>
          <Badge className="text-[10px]" variant="outline">{RISK_PRESETS[preset].label}</Badge>
        </div>
        <div className="grid grid-cols-4 gap-2 text-[11px]">
          <PreviewStat label="Conf min" base={`${previewBase.minConfidence}%`} now={`${previewApplied.minConfidence}%`} />
          <PreviewStat label="Lev max" base={`${previewBase.maxLeverage}x`} now={`${previewApplied.maxLeverage}x`} />
          <PreviewStat label="SL max" base={`${(previewBase.maxStopLossPct*100).toFixed(2)}%`} now={`${(previewApplied.maxStopLossPct*100).toFixed(2)}%`} />
          <PreviewStat label="R:R min" base={`${previewBase.minRiskReward}:1`} now={`${previewApplied.minRiskReward}:1`} />
          <PreviewStat label="Risk/trade" base={`${previewBase.riskPerTradePct}%`} now={`${previewApplied.riskPerTradePct}%`} />
          <PreviewStat label="Trailing" base={`${(previewBase.trailingStopPct*100).toFixed(0)}%`} now={`${(previewApplied.trailingStopPct*100).toFixed(0)}%`} />
          <PreviewStat label="Breakeven" base={`${previewBase.breakevenTriggerPct}%`} now={`${previewApplied.breakevenTriggerPct}%`} />
          <PreviewStat label="Score min" base={`${previewBase.minScore}`} now={`${previewApplied.minScore}`} />
        </div>
      </div>
    </Card>
  );
};

const PreviewStat = ({ label, base, now }: { label: string; base: string; now: string }) => {
  const changed = base !== now;
  return (
    <div className="rounded-lg border border-border/60 bg-background/50 p-1.5">
      <div className="text-[10px] text-muted-foreground">{label}</div>
      <div className={`font-mono text-xs tabular-nums ${changed ? 'font-bold text-primary' : 'text-foreground'}`}>{now}</div>
      {changed && <div className="text-[9px] text-muted-foreground/70 line-through font-mono">{base}</div>}
    </div>
  );
};
