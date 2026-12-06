import { describe, expect, it } from "vitest";
import { findActiveTrade, asPositive, type TradeChatMessage } from "./activeTrade";

const opening = (overrides: Partial<TradeChatMessage> = {}): TradeChatMessage => ({
  id: "m1",
  content: "Abrindo a operação.",
  proposal: {
    summary: "Abrir long BTCUSDT",
    tool: "execute_order",
    args: { symbol: "BTCUSDT", side: "Buy", price: 50000, stopLoss: 49750, takeProfit: 50625, qty: 0.01, leverage: 3 },
  },
  proposal_status: "executed",
  ...overrides,
});

describe("findActiveTrade", () => {
  it("devolve null quando não há abertura", () => {
    expect(findActiveTrade([{ id: "a", content: "oi" }])).toBeNull();
  });

  it("monta a ficha a partir dos args da abertura executada", () => {
    const trade = findActiveTrade([opening()]);
    expect(trade).toMatchObject({
      id: "m1",
      symbol: "BTCUSDT",
      side: "Buy",
      entry: 50000,
      entryEstimated: false,
      stopLoss: 49750,
      takeProfit: 50625,
      qty: 0.01,
      leverage: 3,
      simulated: false,
    });
  });

  it("marca simulação e ignora fechamento registrado depois", () => {
    const trade = findActiveTrade([
      opening({ proposal_status: "simulated", simulated: true }),
      { id: "m2", content: "fechando", proposal: { summary: "Fechar", tool: "execute_close", args: { symbol: "BTCUSDT" } }, proposal_status: "executed" },
    ]);
    expect(trade?.simulated).toBe(true);
    expect(trade?.symbol).toBe("BTCUSDT");
  });

  it("zera a operação real fechada para o mesmo símbolo", () => {
    const trade = findActiveTrade([
      opening(),
      { id: "m2", content: "fechando", proposal: { summary: "Fechar", tool: "execute_close", args: { symbol: "BTCUSDT" } }, proposal_status: "executed" },
    ]);
    expect(trade).toBeNull();
  });

  it("mantém a operação real aberta quando o fechamento é de outro símbolo", () => {
    const trade = findActiveTrade([
      opening(),
      { id: "m2", content: "fechando", proposal: { summary: "Fechar", tool: "execute_close", args: { symbol: "ETHUSDT" } }, proposal_status: "executed" },
    ]);
    expect(trade?.symbol).toBe("BTCUSDT");
  });

  it("aplica o último stop ajustado na operação real", () => {
    const trade = findActiveTrade([
      opening(),
      {
        id: "m2",
        content: "ajustando",
        proposal: { summary: "Ajustar stop", tool: "execute_set_stop", args: { symbol: "BTCUSDT", stopLoss: 49900, takeProfit: 51000 } },
        proposal_status: "executed",
      },
    ]);
    expect(trade?.stopLoss).toBe(49900);
    expect(trade?.takeProfit).toBe(51000);
  });

  it("usa o JSON da resposta quando os args não trazem preço", () => {
    const trade = findActiveTrade([
      opening({
        content: 'Executado: {"symbol":"ETHUSDT","side":"Sell","avgPrice":2500,"qty":0.2}',
        proposal: { summary: "Abrir short", tool: "execute_order", args: { symbol: "ETHUSDT", side: "Sell" } },
      }),
    ]);
    expect(trade).toMatchObject({ symbol: "ETHUSDT", side: "Sell", entry: 2500, qty: 0.2, entryEstimated: false });
  });

  it("sinaliza entrada estimada e ignora símbolo ausente", () => {
    const estimada = findActiveTrade([
      opening({ proposal: { summary: "Abrir", tool: "execute_order", args: { symbol: "BTCUSDT", side: "Buy" } } }),
    ]);
    expect(estimada?.entryEstimated).toBe(true);
    expect(estimada?.entry).toBeUndefined();

    expect(findActiveTrade([opening({ proposal: { summary: "Abrir", tool: "execute_order", args: {} } })])).toBeNull();
  });

  it("considera apenas a última abertura", () => {
    const trade = findActiveTrade([
      opening(),
      opening({
        id: "m2",
        proposal: { summary: "Abrir", tool: "execute_order", args: { symbol: "SOLUSDT", side: "Sell", price: 100 } },
      }),
    ]);
    expect(trade?.id).toBe("m2");
    expect(trade?.symbol).toBe("SOLUSDT");
  });

  it("asPositive aceita apenas números positivos finitos", () => {
    expect(asPositive("2.5")).toBe(2.5);
    expect(asPositive(0)).toBeUndefined();
    expect(asPositive(-1)).toBeUndefined();
    expect(asPositive("abc")).toBeUndefined();
    expect(asPositive(null)).toBeUndefined();
  });
});
