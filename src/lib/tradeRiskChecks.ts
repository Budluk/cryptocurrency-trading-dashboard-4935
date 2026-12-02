/** Conferência da operação do chat contra os limites do robô. Só leitura. */
import { RISK_LIMITS } from "@/config/riskLimits";
import { ROBOT_RISK } from "@/config/robotRiskParams";

export type TradeRiskCheckId = "stop" | "leverage" | "rr";
export type TradeRiskTone = "ok" | "warn" | "unknown";

export type TradeRiskCheck = {
  id: TradeRiskCheckId;
  label: string;
  value: string;
  detail: string;
  tone: TradeRiskTone;
};

const EPSILON = 1e-9;

const positive = (value: unknown): number | undefined => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
};

const decimal = (value: number, digits = 2) => value.toFixed(digits).replace(".", ",");

const percent = (value: number) => `${decimal(value)}%`;

const leverageLabel = (value: number) =>
  `${Number.isInteger(value) ? value : decimal(value, 1)}x`;

/** Avalia stop, alavancagem e R:R; campos ausentes ficam como "unknown". */
export function evaluateTradeRisk(input: {
  entry?: number;
  stopLoss?: number;
  takeProfit?: number;
  leverage?: number;
}): TradeRiskCheck[] {
  const entry = positive(input.entry);
  const stop = positive(input.stopLoss);
  const target = positive(input.takeProfit);
  const leverage = positive(input.leverage);

  const stopPct = entry !== undefined && stop !== undefined
    ? (Math.abs(entry - stop) / entry) * 100
    : undefined;
  const stopTone: TradeRiskTone = stopPct === undefined
    ? "unknown"
    : stopPct + EPSILON >= RISK_LIMITS.minStopPct && stopPct <= RISK_LIMITS.maxStopPct + EPSILON
      ? "ok"
      : "warn";

  const leverageTone: TradeRiskTone = leverage === undefined
    ? "unknown"
    : leverage + EPSILON >= RISK_LIMITS.minLeverage && leverage <= RISK_LIMITS.maxLeverage + EPSILON
      ? "ok"
      : "warn";

  const risk = entry !== undefined && stop !== undefined ? Math.abs(entry - stop) : undefined;
  const reward = entry !== undefined && target !== undefined ? Math.abs(target - entry) : undefined;
  const rr = risk !== undefined && reward !== undefined && risk > 0 ? reward / risk : undefined;
  const rrTone: TradeRiskTone = rr === undefined
    ? "unknown"
    : rr + EPSILON >= ROBOT_RISK.minRiskReward
      ? "ok"
      : "warn";

  return [
    {
      id: "stop",
      label: "Stop",
      value: stopPct === undefined ? "—" : percent(stopPct),
      detail: `${percent(RISK_LIMITS.minStopPct)}–${percent(RISK_LIMITS.maxStopPct)}`,
      tone: stopTone,
    },
    {
      id: "leverage",
      label: "Alavancagem",
      value: leverage === undefined ? "—" : leverageLabel(leverage),
      detail: `${RISK_LIMITS.minLeverage}x–${RISK_LIMITS.maxLeverage}x (teto ${RISK_LIMITS.hardLeverageCap}x)`,
      tone: leverageTone,
    },
    {
      id: "rr",
      label: "R:R",
      value: rr === undefined ? "—" : decimal(rr, 1),
      detail: `mínimo ${decimal(ROBOT_RISK.minRiskReward, 1)}`,
      tone: rrTone,
    },
  ];
}

/** Só as conferências que dá para calcular com os dados disponíveis. */
export function knownTradeRiskChecks(checks: TradeRiskCheck[]): TradeRiskCheck[] {
  return checks.filter((check) => check.tone !== "unknown");
}
