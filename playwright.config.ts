import { defineConfig, devices } from "@playwright/test";

/**
 * Camada E2E leve: aponta para um servidor já existente, sem iniciar webServer.
 *
 * Pré-requisito (CI ou local):
 *   npm run build
 *   npm run preview -- --host 127.0.0.1 --port 4173
 *
 * Para testar outro ambiente: PLAYWRIGHT_BASE_URL=https://meu-preview.example.com npm run test:e2e
 *
 * Nenhum teste envia ordens reais: a única ação de escrita é interceptada e
 * respondida localmente com `dry_run: true`. Os testes de UI usam uma sessão
 * sintética (e2e/session.ts); o ciclo demo exige E2E_EMAIL/E2E_PASSWORD.
 */
const baseURL = process.env.PLAYWRIGHT_BASE_URL || "http://127.0.0.1:4173";

export default defineConfig({
  testDir: "./e2e",
  // O cenário demo faz várias chamadas ao Supabase; o teste que cria a conta
  // anônima eleva o próprio limite para 180 s. Os demais ficam com 90 s para
  // não falharem por variação de rede em runners lentos.
  timeout: 90_000,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never" }]],

  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    // Opcional: reutilizar um Chromium já instalado em ambientes sem download.
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : {},
  },

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
