import { describe, expect, it } from "vitest";
import { parseTradeCandles } from "./tradeChart";

describe("parseTradeCandles", () => {
  it("converte a ordem mais recente primeiro para cronológica", () => {
    const candles = parseTradeCandles([
      ["3000", "12", "14", "11", "13", "100", "0"],
      ["2000", "10", "13", "9", "12", "90", "0"],
    ]);
    expect(candles.map((c) => c.time)).toEqual([2000, 3000]);
    expect(candles[1]).toMatchObject({ open: 12, high: 14, low: 11, close: 13 });
  });

  it("ignora linhas inválidas e respostas que não são lista", () => {
    expect(parseTradeCandles([["3000", "12", "14", "11", "13"], ["bad"], null])).toHaveLength(1);
    expect(parseTradeCandles({ list: [] })).toEqual([]);
    expect(parseTradeCandles(undefined)).toEqual([]);
  });
});
