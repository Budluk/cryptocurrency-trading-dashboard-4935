import { describe, expect, it } from "vitest";
import { buildTradeChartStats, parseOpenPosition, parseTradeCandles } from "./tradeChart";

describe("parseTradeCandles", () => {
  it("converte a ordem mais recente primeiro para cronológica", () => {
    const candles = parseTradeCandles([
      ["3000", "12", "14", "11", "13", "100", "0"],
      ["2000", "10", "13", "9", "12", "90", "0"],
    ]);
    expect(candles.map((c) => c.time)).toEqual([2000, 3000]);
    expect(candles[1]).toMatchObject({ open: 12, high: 14, low: 11, close: 13, volume: 100 });
  });

  it("ignora linhas inválidas e respostas que não são lista", () => {
    expect(parseTradeCandles([["3000", "12", "14", "11", "13"], ["bad"], null])).toHaveLength(1);
    expect(parseTradeCandles({ list: [] })).toEqual([]);
    expect(parseTradeCandles(undefined)).toEqual([]);
  });
});

describe("parseOpenPosition", () => {
  it("lê entrada e mark reais da posição aberta", () => {
    const position = parseOpenPosition({
      list: [{
        symbol: "BTCUSDT",
        side: "Buy",
        size: "0.02",
        avgPrice: "100",
        markPrice: "101",
        leverage: "3",
      }],
    }, "BTCUSDT");
    expect(position).toMatchObject({ side: "Buy", entry: 100, mark: 101, qty: 0.02, leverage: 3 });
  });

  it("ignora posição fechada e símbolo diferente", () => {
    expect(parseOpenPosition({ list: [{ symbol: "BTCUSDT", size: "0" }] }, "BTCUSDT")).toBeNull();
    expect(parseOpenPosition({ list: [{ symbol: "ETHUSDT", size: "1", avgPrice: "10", markPrice: "11" }] }, "BTCUSDT")).toBeNull();
  });
});

describe("buildTradeChartStats", () => {
  it("classifica regime de alta e RVOL acima da média", () => {
    const candles = Array.from({ length: 40 }, (_, index) => ({
      time: index,
      open: 100 + index,
      high: 101 + index,
      low: 99 + index,
      close: 100 + index,
      volume: index === 39 ? 200 : 100,
    }));
    const stats = buildTradeChartStats(candles);
    expect(stats?.regime).toBe("ALTA");
    expect(stats?.rvol).toBe(2);
    expect(stats?.atrPct).toBeGreaterThan(0);
  });
});
