import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invokeBybit } from "@/lib/invokeBybit";
import { TradeLiveChart } from "./TradeLiveChart";

vi.mock("@/lib/invokeBybit", () => ({
  invokeBybit: vi.fn(async (action: string) =>
    action === "get_klines"
      ? {
          success: true,
          data: { list: [[1700000000000, "50000", "50100", "49900", "50050", "12"]] },
        }
      : { success: true, data: { list: [] } },
  ),
}));

const calledActions = () =>
  (invokeBybit as unknown as { mock: { calls: unknown[][] } }).mock.calls
    .map(([action]) => action as string);

const baseProps = {
  symbol: "BTCUSDT",
  side: "Buy",
  entry: 50000,
  stopLoss: 49750,
  takeProfit: 50500,
  qty: 0.01,
  leverage: 4,
};

async function renderChart(props: Partial<typeof baseProps> & { simulated?: boolean; entryEstimated?: boolean } = {}) {
  render(<TradeLiveChart {...baseProps} {...props} />);
  await screen.findByText(/Limites:/);
}

describe("TradeLiveChart", () => {
  beforeEach(() => vi.clearAllMocks());

  it("mostra stop, alavancagem e R:R aprovados dentro dos limites", async () => {
    await renderChart();
    expect(screen.getByLabelText("Stop 0,50%, dentro do limite (0,25%–0,50%)")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Alavancagem 4x, dentro do limite/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^R:R 2,0, dentro do limite/)).toBeInTheDocument();
  });

  it("marca em vermelho o limite violado", async () => {
    await renderChart({ leverage: 9 });
    expect(screen.getByLabelText(/^Alavancagem 9x, fora do limite/)).toBeInTheDocument();
  });

  it("oculta stop e R:R quando a entrada é estimada", async () => {
    await renderChart({ entryEstimated: true });
    expect(screen.queryByLabelText(/^Stop/)).toBeNull();
    expect(screen.queryByLabelText(/^R:R/)).toBeNull();
    expect(screen.getByLabelText(/^Alavancagem 4x, dentro do limite/)).toBeInTheDocument();
  });

  it("na simulação busca velas mas nunca posições reais", async () => {
    await renderChart({ simulated: true });
    expect(calledActions()).toContain("get_klines");
    expect(calledActions()).not.toContain("get_positions");
    expect(screen.getByText(/Simulação ao vivo/)).toBeInTheDocument();
  });

  it("na operação real consulta a posição somente leitura", async () => {
    await renderChart();
    expect(calledActions()).toContain("get_positions");
  });
});
