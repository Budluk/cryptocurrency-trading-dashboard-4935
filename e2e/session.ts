import { expect, type Page } from "@playwright/test";

/**
 * Sessão sintética para os testes de UI.
 *
 * O app agora exige um usuário autenticado (o modo demo é resolvido no servidor
 * e as funções de negociação só aceitam admin). O CI não tem conta real, então
 * os testes de interface semeiam uma sessão local e respondem às rotas do
 * Supabase que o dashboard consulta na carga. Nada sai para a rede de produção
 * e nenhuma ordem é enviada.
 *
 * O teste do ciclo demo precisa de backend real e só roda com E2E_EMAIL /
 * E2E_PASSWORD (conta admin de teste); sem essas variáveis ele é ignorado.
 */
const PROJECT_REF = process.env.VITE_SUPABASE_PROJECT_ID ?? "uohdpxkfgxmtlosnmspf";
export const SESSION_STORAGE_KEY = `sb-${PROJECT_REF}-auth-token`;
export const FAKE_USER_ID = "00000000-0000-4000-8000-000000000001";

const now = () => new Date("2026-12-07T12:00:00.000Z").toISOString();

const FAKE_USER = {
  id: FAKE_USER_ID,
  aud: "authenticated",
  role: "authenticated",
  email: "e2e@example.com",
  email_confirmed_at: now(),
  phone: "",
  confirmed_at: now(),
  last_sign_in_at: now(),
  is_anonymous: false,
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: { full_name: "E2E" },
  identities: [],
  created_at: now(),
  updated_at: now(),
};

const FAKE_SESSION = {
  access_token: "e2e-access-token",
  refresh_token: "e2e-refresh-token",
  token_type: "bearer",
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: FAKE_USER,
};

/**
 * Deve ser chamado antes do primeiro `page.goto`.
 * Semeia a sessão e responde às rotas do Supabase usadas na carga do painel.
 */
export async function installFakeSession(page: Page): Promise<void> {
  // Widgets de terceiros (script do editor e gráficos do TradingView) não fazem
  // parte do app e podem segurar o evento `load` por dezenas de segundos em
  // runners lentos ou sem internet estável. Os erros de rede dessas origens
  // já são ignorados por collectConsoleErrors.
  await page.route("**cdn.gpteng.co**", (route) => route.abort());
  await page.route(/^https?:\/\/([a-z0-9-]+\.)*tradingview\.com\//i, (route) =>
    route.abort(),
  );

  await page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [SESSION_STORAGE_KEY, JSON.stringify(FAKE_SESSION)] as const,
  );

  await page.route("**/auth/v1/user**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(FAKE_USER),
    }),
  );

  // A sessão sintética representa a conta admin de teste: o gate visual do
  // chat/pesquisa consulta has_role via RPC. Vem antes da rota genérica.
  await page.route("**/rest/v1/rpc/has_role*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "true" }),
  );

  // Leituras e escritas do painel: respostas vazias evitam 401 no console.
  await page.route("**/rest/v1/**", (route) => {
    const method = route.request().method();
    const body = method === "GET" || method === "HEAD" ? "[]" : "null";
    return route.fulfill({ status: 200, contentType: "application/json", body });
  });

  // A conta demo é lida com maybeSingle() e criada com insert().select().single();
  // devolver null faria o app ler current_balance de null durante a carga.
  await page.route("**/rest/v1/demo_accounts*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "00000000-0000-4000-8000-000000000002",
        user_id: FAKE_USER_ID,
        initial_balance: 10000,
        current_balance: 10000,
        total_pnl: 0,
        created_at: now(),
        updated_at: now(),
      }),
    }),
  );

  await page.route("**/functions/v1/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: false, error: "stubbed by E2E" }),
    }),
  );
}

/**
 * Login real, usado apenas pelo cenário do ciclo demo quando há credenciais.
 * Nunca é chamado no CI sem E2E_EMAIL/E2E_PASSWORD.
 */
export async function signInWithTestAccount(page: Page): Promise<void> {
  const email = process.env.E2E_EMAIL;
  const password = process.env.E2E_PASSWORD;
  if (!email || !password) {
    throw new Error("E2E_EMAIL/E2E_PASSWORD não configurados");
  }

  await page.goto("/auth");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page.getByRole("heading", { name: "AI Trading" })).toBeVisible({
    timeout: 30_000,
  });
}
