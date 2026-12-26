import { useMemo } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Activity } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  buildOpenPositionsChartData,
  sumOpenPnl,
  type ChartPositionInput,
} from "@/lib/openPositionsChart";

interface OpenPositionsChartProps {
  demoPositions: readonly ChartPositionInput[];
  realPositions: readonly ChartPositionInput[];
}

const money = (value: number) =>
  `${value >= 0 ? "+" : "-"}$${Math.abs(value).toFixed(2)}`;

/** Gráfico comparativo das posições abertas, sem fazer novas chamadas à exchange. */
export const OpenPositionsChart = ({
  demoPositions,
  realPositions,
}: OpenPositionsChartProps) => {
  const data = useMemo(
    () => buildOpenPositionsChartData(demoPositions, realPositions),
    [demoPositions, realPositions],
  );
  const demoPnl = useMemo(() => sumOpenPnl(demoPositions), [demoPositions]);
  const realPnl = useMemo(() => sumOpenPnl(realPositions), [realPositions]);
  const totalPositions = demoPositions.length + realPositions.length;

  return (
    <Card className="border-border/70 bg-card/60">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 pb-3">
        <CardTitle className="flex items-center gap-2 text-sm font-medium">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20" aria-hidden="true">
            <Activity className="h-4 w-4" />
          </span>
          Gráfico de operações em andamento
        </CardTitle>
        <div className="flex flex-wrap gap-2 text-xs">
          <Badge variant="outline" className="border-primary/40 bg-primary/10 font-mono tabular-nums text-primary">
            Demo: {money(demoPnl)} ({demoPositions.length})
          </Badge>
          <Badge variant="outline" className="border-accent/40 bg-accent/10 font-mono tabular-nums text-accent">
            Real: {money(realPnl)} ({realPositions.length})
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        {totalPositions === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border/80 bg-background/30 px-4 py-8 text-center">
            <span className="grid h-10 w-10 place-items-center rounded-full bg-secondary text-muted-foreground" aria-hidden="true">
              <Activity className="h-5 w-5" />
            </span>
            <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
              Nenhuma operação em andamento. Rode 1 ciclo no demo ou abra uma posição real.
            </p>
          </div>
        ) : (
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.15} />
              <XAxis dataKey="symbol" fontSize={11} />
              <YAxis
                fontSize={11}
                width={58}
                tickFormatter={(value: number) => `$${value}`}
              />
              <Tooltip
                formatter={(value: number, name: string) => [money(Number(value)), name]}
                labelFormatter={(label: string) => `Ativo: ${label}`}
              />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar
                dataKey="demo"
                name="Demo (paper)"
                fill="hsl(var(--primary))"
                radius={[4, 4, 0, 0]}
              />
              <Bar
                dataKey="real"
                name="Real"
                fill="hsl(var(--accent))"
                radius={[4, 4, 0, 0]}
              />
            </BarChart>
          </ResponsiveContainer>
        )}
      </CardContent>
    </Card>
  );
};
