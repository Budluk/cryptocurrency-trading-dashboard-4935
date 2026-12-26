import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";

import { activeContract } from "../src/lib/b3Contracts";
import { b3ContractSizing } from "../src/lib/b3Paper";
import { installFakeSession, signInWithTestAccount } from "./session";

const BYBIT_TRADING_ROUTE = "**/functions/v1/bybit-trading";

/**
 * Widgets de terceiros (TradingView e o script gpteng carregado no index.html)
 * emitem mensagens próprias de rede/console que não pertencem ao dashboard.
 * Apenas essas origens conhecidas são ignoradas; qualquer outro erro falha o teste.
 */
const EXTERNAL_WIDGET_PATTERNS = [/tradingview/i, /cdn\.gpteng\.co/i];

function isExternalWidgetMessage(message: string, url = ""): boolean {
  return [message, url].some((value) =>
    EXTERNAL_WIDGET_PATTERNS.some((pattern) => pattern.test(value)),
  );
}

/**
 * O painel pode estar dentro de um <details> recolhido ("Corretoras e
 * simulação"). Abrimos o disclosure apenas quando ele ainda não está visível.
 */
async function ensureExchangePanelVisible(page: Page): Promise<void> {
  const heading = page.getByRole("heading", { name: "B3 + corretoras" });
  if (await heading.isVisible()) return;

  await page.getByText("Corretoras e simulação", { exact: true }).click();
  await expect(heading).toBeVisible();
}

function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];

  page.on("console", (message: ConsoleMessage) => {
    if (message.type() !== "error") return;
    const text = message.text();
    const url = message.location().url ?? "";
    if (isExternalWidgetMessage(text, url)) return;
    errors.push(`${text}${url ? ` @ ${url}` : ""}`);
  });

  page.on("pageerror", (error) => {
    if (isExternalWidgetMessage(error.message)) return;
    errors.push(`pageerror: ${error.message}`);
  });

  return errors;
}

test.beforeEach(async ({ page }) => {
  // Leitura de sinais B3 sem rede/credenciais: o teste só valida a UI.
  await page.route("**/rest/v1/b3_signals*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: "[]",
    }),
  );
});

test("carrega o dashboard sem erros de console não-TradingView", async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await installFakeSession(page);

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "AI Trading" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Visão geral" })).toHaveAttribute(
    "data-state",
    "active",
  );
  await page.waitForLoadState("load");
  await page.waitForTimeout(1000);

  expect(errors.join("\n"), errors.join("\n")).toBe("");
});

test("Visão geral mostra B3 + corretoras, as 9 venues e os contratos vigentes", async ({
  page,
}) => {
  await installFakeSession(page);
  await page.goto("/");

  await expect(page.getByRole("tab", { name: "Visão geral" })).toHaveAttribute(
    "data-state",
    "active",
  );
  await ensureExchangePanelVisible(page);

  // Registry vigente em src/config/exchanges.ts (espelho do registry do backend).
  const venues = [
    "Bybit",
    "Binance Futures",
    "OKX",
    "Bitget",
    "KuCoin Futures",
    "Gate.io Futures",
    "B3 (WIN/WDO)",
    "Bybit Testnet",
    "Binance Testnet",
  ];
  for (const venue of venues) {
    await expect(page.getByText(venue, { exact: true }).first()).toBeVisible();
  }

  // O painel B3 fica montado em abas inativas (forceMount): considera só o visível.
  // Os contratos vigentes mudam no vencimento (WINZ26 → WING27 em 17/12/2026,
  // WDOZ26 → WDOF27 em 02/12/2026), então o teste usa a mesma agenda do app.
  const win = activeContract("WIN");
  const wdo = activeContract("WDO");
  expect(win, "contrato WIN vigente").toBeTruthy();
  expect(wdo, "contrato WDO vigente").toBeTruthy();
  await expect(page.getByText(new RegExp(win!)).filter({ visible: true }).first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText(new RegExp(wdo!)).filter({ visible: true }).first()).toBeVisible({
    timeout: 15_000,
  });
});

test("B3 exibe o sinal e só simula WIN/WDO após confirmação, sem ordem real", async ({
  page,
}) => {
  // Cenário interativo com charts + confirmação + reload: em runners lentos
  // (ex.: 2 vCPUs sem GPU) passa dos 90 s padrão.
  test.setTimeout(180_000);
  await installFakeSession(page);

  // Fixa o horário em um pregão com contratos vigentes (03/12/2026, 12:00 BRT).
  // O shim mantém timers reais; só Date.now()/new Date() ficam parados.
  const fixed = Date.parse("2026-12-03T15:00:00Z");
  await page.addInitScript({
    content: `(() => {
      const fixed = ${fixed};
      const RealDate = Date;
      function FakeDate(...args) {
        return args.length === 0 ? new RealDate(fixed) : new RealDate(...args);
      }
      FakeDate.now = () => fixed;
      FakeDate.parse = RealDate.parse;
      FakeDate.UTC = RealDate.UTC;
      FakeDate.prototype = RealDate.prototype;
      window.Date = FakeDate;
    })();`,
  });

  const orders: Array<{ action?: string }> = [];
  await page.route(BYBIT_TRADING_ROUTE, async (route) => {
    let body: { action?: string } = {};
    try {
      body = route.request().postDataJSON() as { action?: string };
    } catch {
      // health check sem corpo
    }
    orders.push(body);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: false, error: "stubbed by E2E" }),
    });
  });

  const row = (symbol: string, side: string, price: number, stop: number, take: number, at: string) => ({
    symbol, side, price, confidence: 85,
    stop_loss: stop, take_profit: take, created_at: at, executed: false,
  });
  await page.route("**/rest/v1/b3_signals*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        row("WINZ26", "BUY", 130000, 129900, 130200, "2026-12-03T14:58:00Z"),
        row("WDOF27", "SELL", 5400, 5405, 5390, "2026-12-03T14:57:00Z"),
      ]),
    }),
  );
  // Sem ticks no teste: a saída automática não encerra a simulação aberta.
  await page.route("**/rest/v1/b3_ticks*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
  );

  await page.goto("/");
  await page.locator("summary").filter({ hasText: "Mini índice e mini dólar (B3)" }).click();

  const win = page.getByLabel("Sinal pré-entrada Mini índice");
  const wdo = page.getByLabel("Sinal pré-entrada Mini dólar");
  // A carga inicial do painel (charts + consultas) pode passar de 5 s em
  // runners lentos; espera explícita em vez de depender do timeout padrão.
  await expect(win.getByText("Compra")).toBeVisible({ timeout: 20_000 });
  await expect(win.getByText("130.000")).toBeVisible();
  await expect(wdo.getByText("Venda")).toBeVisible();
  await expect(wdo.getByText("5.400")).toBeVisible();
  await expect(page.getByRole("button", { name: "Simular entrada Mini índice" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Simular entrada Mini dólar" })).toBeEnabled();

  // Dimensionamento por risco com o capital padrão (R$ 10.000): orçamento de
  // 0,5% = R$ 50; stop de 100 pts no WIN = R$ 20/contrato → 2 contratos.
  const contracts = b3ContractSizing("WIN", 130000, 129900, 10_000)?.contracts ?? 1;
  expect(contracts, "contratos dimensionados para o sinal de teste").toBe(2);

  await page.getByRole("button", { name: "Simular entrada Mini índice" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: /Confirmar simulação/ })).toBeVisible();
  await expect(dialog.getByText(/Compra · WINZ26/)).toBeVisible();
  // "R$ 20,00" aparece duas vezes no diálogo (linha do stop e resumo do
  // dimensionamento); o texto único evita a violação de strict mode.
  await expect(dialog.getByText("Risco por contrato: R$ 20,00")).toBeVisible();
  await expect(dialog.getByText("1 : 2")).toBeVisible();
  // Abrir e revisar o diálogo não cria simulação: o espelho local pode já
  // existir como lista vazia (o painel persiste o estado inicial), mas não
  // pode conter nenhum registro antes da confirmação.
  const beforeConfirm = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("b3-paper-simulations") ?? "[]"),
  );
  expect(beforeConfirm).toEqual([]);

  await dialog.getByRole("button", { name: "Confirmar simulação" }).click();
  // O dialog só sai do DOM depois da animação de saída (150 ms no desktop);
  // em runners sem GPU ela pode atrasar alguns segundos.
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(win.getByLabel("Simulação aberta Mini índice")).toBeVisible({ timeout: 20_000 });
  await expect(win.getByText(new RegExp(`Compra · ${contracts} contratos`))).toBeVisible();

  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("b3-paper-simulations") ?? "[]"));
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ symbol: "WINZ26", side: "BUY", entryPrice: 130000, contracts });

  // Recarregar mantém a simulação local e nenhuma ordem real foi enviada.
  await page.reload();
  await page.locator("summary").filter({ hasText: "Mini índice e mini dólar (B3)" }).click();
  await expect(page.getByLabel("Simulação aberta Mini índice")).toBeVisible({ timeout: 20_000 });
  expect(orders.filter((body) => body.action === "place_order")).toEqual([]);
});

test("Simular ordem envia dry_run=true e nunca uma ordem real", async ({ page }) => {
  // Abrir o disclosure e clicar no botão passa dos 90 s padrão em runners lentos.
  test.setTimeout(180_000);
  await installFakeSession(page);

  type BybitBody = { action?: string; params?: Record<string, unknown> };
  const sentBodies: BybitBody[] = [];

  await page.route(BYBIT_TRADING_ROUTE, async (route) => {
    const request = route.request();
    let body: BybitBody = {};
    try {
      body = request.postDataJSON() as BybitBody;
    } catch {
      // Requisições sem corpo (health check etc.) também são respondidas localmente.
    }
    sentBodies.push(body);

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        body.action === "place_order"
          ? { success: true, data: { simulated: true, reason: "dry_run" } }
          : { success: false, error: "stubbed by E2E" },
      ),
    });
  });

  await page.goto("/");
  await ensureExchangePanelVisible(page);

  await page.getByRole("button", { name: "Simular ordem" }).click();

  await expect
    .poll(() => sentBodies.find((body) => body.action === "place_order"))
    .toBeTruthy();

  const order = sentBodies.find((body) => body.action === "place_order");
  expect(order?.params?.dry_run).toBe(true);
  expect(order?.params).toMatchObject({
    dry_run: true,
    exchange: "BINANCE",
    symbol: "BTCUSDT",
    side: "Buy",
  });
  // A UI não envia chaves, tokens nem opt-in de live trading.
  expect(JSON.stringify(order)).not.toMatch(/api[_-]?key|api[_-]?secret|token/i);
});

test("Modo demo roda ciclo paper, persiste e nunca envia ordem real", async ({ page }) => {
  // O modo demo agora é resolvido no servidor e exige sessão autenticada.
  // Sem uma conta de teste admin no CI, o cenário fica fora (as funções de
  // demo não são executadas anonimamente).
  test.skip(
    !process.env.E2E_EMAIL || !process.env.E2E_PASSWORD,
    "Requer E2E_EMAIL/E2E_PASSWORD com uma conta admin de teste",
  );
  // O cenário faz várias idas ao Supabase (conta demo, posições, reload).
  // Em runners lentos isso passa de 60 s, então o limite maior vale só aqui.
  test.setTimeout(180_000);
  type BybitBody = { action?: string; params?: Record<string, unknown> };
  const sent: Array<{ body: BybitBody; afterDemo: boolean }> = [];
  let afterDemo = false;
  // A conta demo vem do Supabase; espera o load terminar antes do ciclo.
  const demoLoaded = page.waitForEvent("console", {
    predicate: (message) => message.text().includes("[DEMO] Conta $"),
    timeout: 45_000,
  });

  await page.route(BYBIT_TRADING_ROUTE, async (route) => {
    const request = route.request();
    let body: BybitBody = {};
    try {
      body = request.postDataJSON() as BybitBody;
    } catch {
      // Sem corpo: apenas health check.
    }
    sent.push({ body, afterDemo });

    const ticker = {
      symbol: "BTCUSDT",
      lastPrice: "50000",
      price24hPcnt: "1.5",
      turnover24h: "5000000",
      bid1Price: "49999",
      ask1Price: "50001",
    };
    const response =
      body.action === "get_instruments"
        ? {
            success: true,
            data: [
              {
                symbol: "BTCUSDT",
                status: "Trading",
                quoteCoin: "USDT",
                lotSizeFilter: { minOrderQty: "0.001", qtyStep: "0.001", maxOrderQty: "100" },
              },
            ],
          }
        : body.action === "get_ticker" || body.action === "get_tickers"
          ? { success: true, data: [ticker] }
          : { success: false, error: "stubbed by E2E" };

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(response),
    });
  });

  await page.route("https://api.bybit.com/v5/market/tickers*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ result: { list: [{ lastPrice: "50000" }] } }),
    }),
  );

  await signInWithTestAccount(page);
  await page.goto("/");
  await page.getByRole("tab", { name: "Robô" }).click();
  // O demo é o padrão: a primeira carga já abre em paper, sem chave gravada.
  await expect(page.getByText("Modo Demo (paper)")).toBeVisible();
  await expect(page.getByRole("switch").first()).toBeChecked();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("trading-demo-mode")))
    .toBe(null);
  // Um ciclo disparado antes do load da conta demo abortaria por falta de
  // conta; o console confirma o load e o saldo não-zero confirma a pintura.
  await demoLoaded;
  await expect(page.getByText(/Saldo virtual: \$[1-9][\d,.]*/)).toBeVisible();
  afterDemo = true;

  await page.getByRole("button", { name: /Rodar 1 ciclo/ }).click();
  await expect(page.getByText(/Posições: 1\/10/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Gráfico de operações em andamento")).toBeVisible();
  await expect(page.getByText(/Demo: [+-]?\$[\d.]+ \(1\)/)).toBeVisible({ timeout: 30_000 });

  const demoBodies = sent.filter((entry) => entry.afterDemo).map((entry) => entry.body);
  expect(demoBodies.some((body) => body.action === "get_tickers")).toBe(true);
  expect(demoBodies.filter((body) => body.action === "place_order")).toEqual([]);
  expect(demoBodies.filter((body) => body.action === "set_trading_stop")).toEqual([]);
  expect(demoBodies.filter((body) => body.action === "get_positions")).toEqual([]);
  expect(demoBodies.filter((body) => body.action === "get_balance")).toEqual([]);
  expect(demoBodies.filter((body) => body.action === "set_leverage")).toEqual([]);

  // Fechar a posição paper completa o ciclo: PnL realizado volta para o saldo.
  await page.locator("summary").filter({ hasText: "Limites e gestão de risco" }).click();
  await page.getByRole("button", { name: "Fechar" }).first().click();
  await expect(page.getByText(/Posições: 0\/10/)).toBeVisible({ timeout: 15000 });

  // Recarregar não pode restaurar o robô em modo real nem a posição fechada.
  const [positionsResponse] = await Promise.all([
    page.waitForResponse((response) =>
      response.url().includes("/rest/v1/demo_positions") &&
      response.url().includes("status=eq.open") &&
      response.request().method() === "GET"),
    page.reload(),
  ]);
  const openPositions = await positionsResponse.json();
  expect(Array.isArray(openPositions) && openPositions.length).toBe(0);

  await page.getByRole("tab", { name: "Robô" }).click();
  await expect(page.getByText("Demo (paper)", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/Posições: 0\/10/)).toBeVisible({ timeout: 15000 });
  await expect(page.getByText(/Posições: 1\/10/)).toHaveCount(0);
  expect(sent.filter((entry) => entry.body.action === "place_order")).toEqual([]);
});
