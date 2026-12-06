import { describe, expect, it } from "vitest";
import { RISK_LIMITS } from "@/config/riskLimits";
import { evaluateTradeRisk, knownTradeRiskChecks } from "./tradeRiskChecks";

const byId = (checks: ReturnType<typeof evaluateTradeRisk>, id: string) =>
  checks.find((check) => check.id === id)!;

describe("evaluateTradeRisk", () => {
  it("aprova stop, alavancagem e R:R dentro dos limites", () => {
    const checks = evaluateTradeRisk({ entry: 50000, stopLoss: 49750, takeProfit: 50500, leverage: 4 });
    expect(checks.map((check) => check.tone)).toEqual(["ok", "ok", "ok"]);
    expect(byId(checks, "stop").value).toBe("0,50%");
    expect(byId(checks, "leverage").value).toBe("4x");
    expect(byId(checks, "rr").value).toBe("2,0");
  });

  it("reprova stop mais largo que o teto", () => {
    const stop = byId(evaluateTradeRisk({ entry: 50000, stopLoss: 49500 }), "stop");
    expect(stop.tone).toBe("warn");
    expect(stop.value).toBe("1,00%");
    expect(stop.detail).toBe("0,25%–0,50%");
  });

  it("reprova stop mais curto que o piso operacional", () => {
    const stop = byId(evaluateTradeRisk({ entry: 50000, stopLoss: 49900 }), "stop");
    expect(stop.tone).toBe("warn");
    expect(stop.value).toBe("0,20%");
  });

  it("respeita o piso e o teto de alavancagem", () => {
    const tone = (leverage: number) => byId(evaluateTradeRisk({ leverage }), "leverage").tone;
    expect(tone(RISK_LIMITS.minLeverage)).toBe("ok");
    expect(tone(RISK_LIMITS.maxLeverage)).toBe("ok");
    expect(tone(RISK_LIMITS.minLeverage - 1)).toBe("warn");
    expect(tone(RISK_LIMITS.maxLeverage + 1)).toBe("warn");
    expect(tone(RISK_LIMITS.hardLeverageCap)).toBe("warn");
    expect(byId(evaluateTradeRisk({ leverage: RISK_LIMITS.hardLeverageCap }), "leverage").detail)
      .toContain("teto 8x");
  });

  it("reprova R:R abaixo do mínimo e aprova no limite", () => {
    const low = byId(evaluateTradeRisk({ entry: 100, stopLoss: 99.5, takeProfit: 100.8 }), "rr");
    expect(low.tone).toBe("warn");
    expect(low.value).toBe("1,6");

    const limit = byId(evaluateTradeRisk({ entry: 100, stopLoss: 99.5, takeProfit: 100.85 }), "rr");
    expect(limit.tone).toBe("ok");
    expect(limit.detail).toBe("mínimo 1,7");
  });

  it("calcula distâncias em módulo, funcionando também para venda", () => {
    const checks = evaluateTradeRisk({ entry: 100, stopLoss: 100.4, takeProfit: 99.2, leverage: 3 });
    expect(checks.map((check) => check.tone)).toEqual(["ok", "ok", "ok"]);
    expect(byId(checks, "stop").value).toBe("0,40%");
  });

  it("deixa como unknown o que não dá para calcular", () => {
    const checks = evaluateTradeRisk({ leverage: 4 });
    expect(checks.map((check) => check.tone)).toEqual(["unknown", "ok", "unknown"]);
    expect(byId(checks, "stop").value).toBe("—");
    expect(byId(checks, "rr").value).toBe("—");
  });

  it("ignora valores inválidos ou não positivos", () => {
    const checks = evaluateTradeRisk({ entry: 0, stopLoss: -1, takeProfit: Number.NaN, leverage: 0 });
    expect(checks.every((check) => check.tone === "unknown")).toBe(true);
  });

  it("knownTradeRiskChecks remove as conferências sem dados", () => {
    const known = knownTradeRiskChecks(evaluateTradeRisk({ leverage: 5 }));
    expect(known).toHaveLength(1);
    expect(known[0].id).toBe("leverage");
  });
});
