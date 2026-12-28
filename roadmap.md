# Roadmap

## Itens P2 da revisão de segurança (27/12/2026)
- [x] **SSRF** (`_shared/urlSafety.ts`, `tradingChat.ts`, `researchAgent.ts`): `isPublicHttpUrl` agora bloqueia IPv4 privado/reservado/faixas de documentação, IPv6 fora de unicast global, `localhost`/sufixos internos, nomes de uma tag, credenciais na URL e portas diferentes de 80/443; `safeFetch` resolve A/AAAA via DNS-over-HTTPS (Cloudflare, falha fechado), rejeita se qualquer IP for privado e usa `redirect: 'manual'`, revalidando cada salto (inclusive relativo) com limite de 4 redirects. Usado em `fetch_page`, transcrição do YouTube e `researchAgent`; erros de rede não vazam mais mensagem interna. Testes em `_shared/urlSafety.test.ts`.
- [x] **CORS por origem** (`_shared/cors.ts`): todas as 12 edge functions usam `guardCors` (OPTIONS + 403 para origem não permitida) e não há mais `Access-Control-Allow-Origin: *`; produção (`https://cryptocurrency-trading-dashboard-4935.lovable.app`), `lovable.dev`, localhost de dev (8080/4173/3000) e os previews HTTPS deste projeto no editor Lovable (UUID fixo, mesmo padrão de `previewAuthStorage.ts`) são o padrão, e `ALLOWED_ORIGINS` (vírgula) acrescenta origens extras. Respostas de `handleTradingChat`/`handleResearch` recebem `applyCors` (streaming preservado) e chamadas sem Origin (webhooks, service role, smoke) continuam funcionando. Testes em `_shared/cors.test.ts`.
- [x] **`portfolio-rebalancer`**: passou a exigir `requireAdmin` (antes só exigia login) e usa a identidade do token verificado; consultas seguem com o JWT do chamador (RLS ativa). Chamada interna (service role) sem usuário retorna 400.
- [x] **Webhook TradingView**: removido o caminho legado não-B3 (`TRADINGVIEW_WEBHOOK_SECRET`, HMAC sem timestamp, `TRADINGVIEW_ENABLE_LIVE`, `place_order`/`set_leverage` e memória de agente). `tradingview-webhook` agora aceita somente alertas B3 com HMAC v1 (`X-B3-Timestamp` + `X-B3-Signature`); payload não-B3 autenticado recebe 400 `unsupported_market`. Docs (`deploy-checklist`, `go-live-checklist`, `secrets-runbook`, `.env.example`) atualizadas.
- [x] **CI/Workflows**: `permissions: contents: read` no topo de `ci.yml`, `agent-loop.yml` e `smoke.yml`; job `secret-scan` mantém `contents: read` + `pull-requests: read`; `notify-failure` e `smoke` preservam suas permissões específicas.
- [x] **`config.toml`**: removida a entrada inexistente `tv-b3-webhook`; `tradingview-webhook` segue com `verify_jwt = false` (autentica por HMAC v1).
- [x] Validação local: `deno check` nas 12 edge functions (exit 0), 191 testes Bun em `_shared` (16 arquivos) + 4 de `b3Authentication.test.ts` + 3 de `hmacSignature.test.ts`, `eslint` nos arquivos alterados. O CI ganhou passos para `cors.test.ts`, `urlSafety.test.ts` e `b3Authentication.test.ts`.
- [ ] **Deploy pendente** (manual, um por vez): redeployar todas as 12 funções tocadas — obrigatórias `bybit-trading`, `tradingview-webhook`, `ai-market-analysis`; depois `portfolio-rebalancer`, `ai-comprehensive-analysis`, `ai-signal-gateway`, `ai-trading-intelligence`, `market-intelligence`, `ml-adaptive-learning`, `ml-auto-corrector`, `order-flow-analysis`, `sentiment-analysis`. Validar sonda anônima 401, webhook B3 sem assinatura 401 e com HMAC v1 `ignored`, origem não permitida 403 (via curl com `Origin`) e admin no chat.
- [ ] **Validação ao vivo no Supabase** (painel/SQL Editor): Advisor/RLS, `verify_jwt` efetivo e remoção dos segredos `TRADINGVIEW_*` (não são mais lidos) no cofre de Edge Functions.

## Revisão de segurança e endurecimento do chat (26/12/2026)
- [x] **Gate de administrador no chat** (`bybit-trading/index.ts`, `_shared/tradingChat.ts`): `requireAdmin` agora roda antes do roteamento `chat_*`; `handleTradingChat` recebe a identidade já verificada (nunca do corpo) e responde **403** sem admin/serviço — não cai mais no `ANON_ID` para usuário comum nem para token inválido. O `exec` do chat propaga `__auth_user_id` (estado de risco e credenciais do admin correto) e o chat tem rate limit de 30 req/min por usuário.
- [x] **Rate limit** (`_shared/rateLimit.ts`): identificador virou hash do token inteiro (antes os 16 primeiros caracteres eram iguais em todo JWT e todos dividiam o mesmo bucket), `x-api-key` também vai em hash e o IP usa o último valor de `x-forwarded-for` (não o forjável à esquerda) ou `x-real-ip`; o fallback em memória ganhou poda de expirados, teto de 5.000 chaves e limite de `maxRequests + 1` por bucket, e a janela é limitada a 10 min.
- [x] **Erros internos**: novo `_shared/publicError.ts` (`PublicError`); `exchangeGateway` e `bybit-trading` só expõem mensagem de validação/limite conhecida, e qualquer outro erro vira mensagem genérica com o detalhe apenas no log. `tradingChat` não devolve mais `detail` do provedor de IA; `researchAgent`, `ai-market-analysis`, `ai-comprehensive-analysis`, `ai-signal-gateway`, `ai-trading-intelligence`, `market-intelligence`, `ml-adaptive-learning`, `ml-auto-corrector`, `order-flow-analysis`, `portfolio-rebalancer` e `sentiment-analysis` também passaram a devolver mensagem genérica.
- [x] **`requireAdmin`**: comparação do token interno (service role) em tempo constante.
- [x] **CI/Deno**: anotação de tipo em `tradingChat.ts` (`runB3Simulation`) para passar no `deno check` estrito com Deno 2.9/TS 6.
- [x] Validação local: `deno check` nas 12 edge functions, 161 testes Bun em `_shared` (12 arquivos, incluindo os novos de rate limit e gate do chat) + 3 de `hmacSignature.test.ts`, `eslint` nos arquivos alterados.
- [ ] **Deploy pendente** (fora do CI, um por vez, sem token do CLI nesta máquina): redeployar `bybit-trading` (obrigatório para o gate do chat) e as funções alteradas de erro genérico (`ai-market-analysis`, `ai-comprehensive-analysis`, `ai-signal-gateway`, `ai-trading-intelligence`, `market-intelligence`, `ml-adaptive-learning`, `ml-auto-corrector`, `order-flow-analysis`, `portfolio-rebalancer`, `sentiment-analysis`); depois repetir a sonda anônima (401) e conferir o chat com admin (200) e sem admin (403).
- [x] **P2 da revisão** (implementados em 27/12/2026 — ver seção abaixo): SSRF com DNS/redirect manual em `_shared/urlSafety.ts`, CORS restrito por origem em todas as funções, `requireAdmin` em `portfolio-rebalancer`, caminho legado do TradingView removido, `permissions` nos workflows e `tv-b3-webhook` removido do `config.toml`. Resta apenas a validação ao vivo do Advisor/RLS no painel do Supabase.

## Identidade visual e polimento do painel (25/12/2026)
- [x] **Tokens e superfícies** (`src/index.css`): paleta dark mais coesa (azul-carvão + verde-água), borda padrão `hsl(var(--border))` (corrige contornos herdando `currentColor`), fundo com gradientes radiais e grade técnica discreta, cartões com gradiente sutil e realce superior, scrollbar fina, foco visível e números tabulares.
- [x] **Navegação e cabeçalho** (`Index.tsx`, `SystemStatusBar.tsx`): cabeçalho fixo no desktop com marca em destaque, abas em trilho arredondado com pílula ativa em verde-água (no mobile "Visão geral" vira "Visão" e o `aria-label` mantém o nome completo) e chips de status com ponto colorido.
- [x] **Componentes** (`ui/card`, `ui/button`, `ui/input`, `ui/textarea`, `ui/tabs`): cartões `rounded-xl` consistentes, botões com sombra/hover refinados (ghost/outline sem azul), inputs com borda visível e foco suave.
- [x] **Visão geral, robô e chat**: resumo da conta Bybit em colunas com divisores, títulos com ícone em chip, estados de carregamento/vazio em cartões tracejados e botão do assistente com gradiente e brilho; botões do robô quebram linha no mobile (corrige overflow de 79 px na aba Robô em 390 px).
- [x] **Acesso**: tela de login/recuperação com a marca "AI Trading", cartão translúcido, aviso de erro em caixa e abas com estado ativo em destaque; `index.html` com `lang="pt-BR"`, título/descrição e `theme-color`.
- [x] Validação local: `tsc`, `eslint`, 134 testes Vitest (18 arquivos), `vite build` (produção e development); prévia Playwright em desktop (1440 px) e mobile (390 px) sem overflow horizontal em todas as abas e sem erros de console próprios do app.
- [x] Publicado no Lovable em 25/12/2026 ("Seu site foi atualizado") e conferido no app publicado: bundle `assets/index-Du-EnmH1.js`, `lang="pt-BR"`, título "AI Trading · Painel operacional", cabeçalho/abas/cartões novos e sem erros de console. Nenhuma edge function foi alterada (sem redeploy).

## Polimento visual das telas internas e acessibilidade (26/12/2026)
- [x] **Robô** (`MultiAssetTrader`): cabeçalho com ícone em chip e ponto de status, tiles de Alavancagem/Posições/Proteção com borda e números `font-mono tabular-nums`, card "Modo Demo (paper)" refinado, aviso de modo real arredondado, controles com quebra de linha (`Iniciar robô` largura total no mobile), "Posições Max" com ícone e botões `-`/`+` com `aria-label`, e cards "ML Adaptativo", "Gestão de Saídas", "Ordens Armadas S/R", "AI Trading Intelligence", "Market Intelligence", "Opções Avançadas" e "Trades Recentes" em `rounded-xl border` com sub-tiles arredondados; emojis duplicados removidos de três títulos e regra CSS legada `.robot-controls > .grid > div { border-bottom }` removida de `index.css`.
- [x] **Ajustes** (`AutoTraderSettings`): cabeçalho com ícone em chip e subtítulo, seções em `<section>` arredondadas (Gerenciamento de Risco com selo "Essencial", Proteção de Posições, Horário de Operação, Notificações), linhas de switch em caixas arredondadas, status do Auto Trader em card com tone primary quando ativo e inputs numéricos monoespaçados.
- [x] **Demais telas**: `OpenPositionsChart` com cabeçalho em linha (corrige empilhamento centralizado) e estado vazio tracejado; `TradingChat` com sheet translúcido, cabeçalho com chip, estado vazio tracejado e chips de sugestão maiores; `TradeHistoryTimeline`, `ObservabilityPanel` (métricas em tiles) e `ResearchTab` com cabeçalhos em chip e estados vazios tracejados; `RiskPresetSelector`/`RiskPresetEditor`, `GateAuditTable` e `AntiLossMonitor` migrados de indigo/roxo para a paleta primary/accent (preset em grade de 1 coluna no mobile).
- [x] **Acessibilidade (axe-core, 0 violações críticas/graves)**: `aria-label` em todos os switches do robô e de Ajustes (incluindo o de "Modo Demo (paper)"), sliders e inputs de Ajustes, selects do histórico, barra de ocupação de posições, botão de atualizar do `AntiLossMonitor`, `aria-label` dos links "Abrir no TradingView" alinhado ao texto visível e `aria-label` do `Slider` repassado ao thumb.
- [x] Validação local: `tsc`, `eslint`, 134 testes Vitest (18 arquivos), `vite build` (produção e development); prévia de produção (`vite preview`) em Playwright: overflow horizontal 0 em desktop (1440 px) e mobile (390 px) e zero erros de console próprios do app; varredura axe-core sem violações críticas/graves em Visão geral (com B3 + corretoras abertos), Robô (recolhido e expandido), Histórico, Pesquisa, Observar, Ajustes e chat aberto.
- [x] **E2E Playwright corrigido** (`e2e/session.ts`, `e2e/dashboard.spec.ts`, `e2e/accessibility.spec.ts`): widgets externos (script do editor e TradingView) são bloqueados nas rotas da sessão sintética (não seguram mais o `load`); o teste da Visão geral usa `activeContract()` em vez de `WINZ26`/`WDOZ26` fixos (rollover para `WING27`/`WDOF27` em dez/2026); o diálogo de simulação valida "Risco por contrato: R$ 20,00" (locator sem ambiguidade), o espelho local vazio antes de confirmar e o dimensionamento por risco (capital padrão R$ 10.000 → 2 contratos no sinal de teste); timeouts de 180 s nos cenários interativos e de axe-core, e espera da animação de saída do diálogo. Resultado: **6 passaram, 1 pulado** (só o ciclo demo real, que exige `E2E_EMAIL`/`E2E_PASSWORD`), em 2,3 min.

## B3: custos, relatório do paper, monitoramento do bridge e performance (25/12/2026)
- [x] **Custos e slippage** no paper e no backtest do chat: emolumentos B3 por contrato/lado (WIN R$ 0,25; WDO R$ 0,20), corretagem 0, slippage adverso de 1 tick na saída (`b3AdverseFill`, estendido para entrada+saída no backtest), IR day trade de 20% sobre o ganho positivo. `result_brl` continua sendo o líquido; bruto, emolumentos e IR ficam gravados separados.
- [x] **Backtest robusto**: expectativa por trade, profit factor, drawdown máximo, pior trade, % de dias positivos, desempenho por horário (BRT) e walk-forward (primeira/segunda metade) em `simulate_b3_entries` e `compare_b3_strategies`.
- [x] **Travas extras no paper**: primeiros e últimos 5 min do pregão, véspera de feriado, cooldown de 15 min após stop no mesmo ativo (painel e chat; backtest também respeita horário, véspera e cooldown).
- [x] **Relatório do paper** no painel (`b3PaperReport`): curva de capital em SVG memoizado, PnL por ativo/estratégia/horário, resumo diário, histórico filtrável (ativo, resultado, período) e exportação CSV (`;`, compatível com Excel). Nova coluna `strategy` e detalhamento `gross_brl/fees_brl/ir_brl` em `b3_paper_trades` (migration `20261225120000_b3_paper_trade_costs.sql` aplicada no SQL Editor).
- [x] **Chat**: ferramentas `get_b3_paper_report` (filtros por ativo/resultado/período), `close_b3_paper_trade` (em `CONFIRM_TOOLS`, só fecha simulação paper com confirmação e aplica custos) e `compare_b3_strategies` (4 estratégias com custos e walk-forward); `open_b3_paper_trade` aceita `strategy`; `get_b3_market` devolve o bloco `bridge` (ativo ≤90 s, atrasado ≤2 min, offline/alerta >2 min). `CHAT_TOOL_ADDENDUM` atualizado com comandos e custos.
- [x] **Monitoramento do bridge/Profit Pro**: o painel atualiza o relógio a cada 15 s, mostra banner de atraso (>90 s) e offline (>2 min) com botão "Testar reconexão", e o bridge C# ganhou `Alerter` (Telegram e/ou webhook, cooldown, recuperação, `--test-alert`), documentado em `bridge.env.example` e `README.md`; compilado com `build.cmd`.
- [x] **Alertas sonoros/notificação**: bipe e notificação (aba em segundo plano) também no encerramento do paper (stop/alvo/manual/automático) e quando o bridge cai/volta; preferências e áudio centralizados em `src/lib/b3Alerts.ts`.
- [x] **Performance/mobile**: `B3Panel` e `B3LiveCharts` em chunks separados (lazy + Suspense), `B3CandlestickChart` memoizado, relatório com `useMemo`, cabeçalhos/badges com quebra de linha; conferido em prévia Playwright (1280 px e 390 px, sem overflow horizontal e sem erros de console).
- [x] Validação local: `tsc`, `eslint`, 134 testes Vitest (18 arquivos), 24 testes de `tradingChat.test.ts` (via shim `bun:test` + esbuild/Node), `validate-b3-v2.cjs` 6/6, `vite build` (produção e development).
- [ ] Pendências que dependem do usuário: `B3_ALERT_TELEGRAM_BOT_TOKEN`/`B3_ALERT_TELEGRAM_CHAT_ID` ou `B3_ALERT_WEBHOOK_URL` no `bridge.env` (e reiniciar o bridge); alerta real no TradingView (`b3_signals` vazia); notificação com o app fechado (Web Push/SMTP).

## Tela de APIs das corretoras (17/12/2026)
- [x] Nova tela **Ajustes → APIs das corretoras** (`ExchangeApiKeysPanel`) para cadastrar/remover chaves de Binance, OKX, Bitget, KuCoin, Gate.io, Binance Testnet e Bybit Testnet, com passphrase para OKX/Bitget/KuCoin; Bybit segue no caminho nativo e a B3 só recebe sinais.
- [x] Backend na `bybit-trading` (admin + service role): ações `exchange_keys_list`, `exchange_keys_save` e `exchange_keys_delete`; segredo cifrado com AES-GCM (HKDF-SHA256 do `SUPABASE_SERVICE_ROLE_KEY`) e gravado em `public.exchange_credentials` (sem grants para `anon`/`authenticated`). A listagem devolve só dica `••••1234` e datas.
- [x] Migration `20261217120000_exchange_credentials.sql` aplicada no SQL Editor; Edge Function redeployada pela aba **Code** com o novo `_shared/exchangeKeys.ts`.
- [x] Roteador multi-exchange usa a credencial salva para leituras reais quando completa (env como fallback); ordens reais continuam exigindo `*_ENABLE_LIVE`, confirmação HMAC e risco, e nenhuma ordem real foi habilitada.
- [x] Validação em produção: sonda anônima 401, admin lista vazio, salvar/listar/remover credencial de teste sem vazar segredo, validações em português para passphrase ausente, corretora inválida e chave curta. Detalhes em `docs/exchange-api-keys.md`.
- [x] Frontend publicado no Lovable em 19/12/2026 (bundle `index-D1j9sEc4.js`) e validado logado no app publicado: OKX exibe o campo de passphrase e bloqueia o envio sem ela; salvar Binance de teste mostra `••••9876` sem vazar chave/segredo no DOM ou `localStorage`; remover apaga e a lista fica vazia. Build local, typecheck, lint e 33 testes Vitest verdes (3 arquivos). Nenhuma ordem real executada.

## Status e verificacao (10/12/2026)
- [x] App publicado validado: login admin, abas, painel B3 com `WINZ26`/`WDOF27`, botoes "Simular entrada" visiveis e desabilitados sem sinal, demo como padrao, zero erros de console e zero funcoes com falha.
- [x] FreeLLMAPI religado por tunel rapido; diagnostico `provider=freellmapi`, `fallback=false`. A URL e temporaria (procedimento em `docs/freellmapi-tunnel.md`).
- [ ] SMTP proprio: bloqueado por falta da credencial do provedor (Resend/SendGrid/Gmail).
- [ ] B3 real via TradingView (Worker Cloudflare + tunel fixo): bloqueado porque a conta Cloudflare nao esta autenticada nesta sessao e nao ha dominio confirmado para tunel nomeado.
- [x] Checklist de go-live documentado em `docs/go-live-checklist.md`; ligar dinheiro real continua decisao do usuario.

## Login e recuperação de senha (08/12/2026)
- [x] Contas admin conferidas no Supabase (`budniaklucas90@gmail.com` e `lucasbudniak0013@gmail.com` existem e estão confirmadas); login real validado de ponta a ponta com conta de teste criada e removida em seguida.
- [x] `SITE_URL` do Supabase estava em `http://localhost:3000` e o domínio publicado não estava na lista de redirecionamentos — o link de "Esqueci minha senha" caía no localhost. Corrigido para `https://cryptocurrency-trading-dashboard-4935.lovable.app` com produção, preview e localhost na lista.
- [x] Formulário de acesso: botão sempre habilitado (não trava com preenchimento automático) e erro persistente no cartão, além do aviso rápido.
- [x] E2E adaptado ao gate de login: sessão sintética para os testes de UI; ciclo demo só roda com `E2E_EMAIL`/`E2E_PASSWORD`.
- [x] Correção publicada pelo Lovable em 08/12/2026 e validada no domínio de produção: login mostra erro inline, botão de recuperação responde e o pedido de reset envia `redirect_to` para `/reset-password` no domínio publicado.

## Endurecimento das Edge Functions (09/12/2026 UTC)
- [x] Senha de `lucasbudniak@gmail.com` redefinida direto no SQL Editor (sem depender de e-mail) e papel `admin` concedido em `public.user_roles`; login validado no app publicado com todas as abas, incluindo **Pesquisa**, sem erros de console e sem chamadas de função com falha.
- [x] Oito funções redeployadas via CLI (`--use-api --yes`) com o `requireAdmin`: `bybit-trading`, `ai-market-analysis`, `ai-signal-gateway`, `ai-comprehensive-analysis`, `ml-adaptive-learning`, `ml-auto-corrector`, `order-flow-analysis` e `sentiment-analysis`.
- [x] `ai-market-analysis` também exige administrador na análise de mercado (usa service role e provedores pagos); somente `ai_status` segue público e somente-leitura. `ml-auto-corrector` entrou no `config.toml` com `verify_jwt = true`.
- [x] Sonda com a chave anônima em todas as oito funções passou a retornar **401**; a mesma chamada com o token de administrador retorna **200**. `ai_status` continua respondendo só provedor/fallback/latência.
- [x] `ai-trading-intelligence` e `market-intelligence` (usadas por `useAITradingIntelligence`/`useMarketIntelligence`) também receberam `requireAdmin` e foram redeployadas; sonda anônima 401 e token admin 200 validados.
- [x] `admin-password-reset` removida: estava com `verify_jwt = false`, aceitava `email` sem autenticação, não existe no repositório nem é chamada pelo frontend — era um reset de senha aberto para qualquer pessoa com a chave anônima.
- [ ] Superfície legada: o projeto tem 99 funções, 67 com `verify_jwt = false`, muitas de versões antigas (Bybit/Binance/robô/e-mail). `send-password-reset-email` e `execute-trades` continuam abertas e sem uso no frontend; não foram removidas porque o projeto Supabase é compartilhado com outros apps. Revisar/desativar com o dono de cada app.
- [ ] E-mail de recuperação ainda depende de SMTP próprio: o SMTP padrão do plano free não entrega de forma confiável (pedido de reset retorna 200, mas a mensagem não chega).
- [x] FreeLLMAPI publicado por túnel rápido do Cloudflare e configurado em `FREELLMAPI_URL` + `FREELLMAPI_KEY`; diagnóstico do chat passou a retornar provedor `freellmapi` sem fallback. A URL é temporária: ao reiniciar o túnel ela muda (procedimento em `docs/freellmapi-tunnel.md`).

## Limpeza de duplicatas (09/12/2026 UTC)
- [x] Removidas **79 Edge Functions legadas** que duplicavam as 12 do app (famílias antigas Bybit/Binance, robôs, sinais, ML, notificadores, proxy de dados e o webhook antigo). O projeto caiu de 99 para **20 funções**.
- [x] Antes de apagar, o código de 72 funções foi baixado para `%USERPROFILE%\Documents\edge-functions-backup-20261209` (`.eszip`). As outras 7 não tinham código recuperável pela API (`Function store not found`), então nada foi perdido.
- [x] Mantidas 12 do app + 8 de outros usos: `football-api`, `football-proxy`, `fetch-fixtures`, `fetch-odds`, `analyze-image`, `analyze-news`, `send-support-email`, `telegram-notifier`. Nenhuma delas é chamada pelo frontend deste repositório.
- [x] Segredos duplicados/lixo removidos: `B3_WEBHOOK_SECRET j` e `day trader ia 2`. `B3_WEBHOOK_SECRET` e `TRADINGVIEW_WEBHOOK_SECRET` foram mantidos (usados pelo `tradingview-webhook`).
- [x] Pós-limpeza: `exchange_list` (9 venues), diagnóstico `freellmapi` e login/todas as abas validados; sondas anônimas seguem em 401 e nenhuma ordem real foi executada.

## Confiabilidade e validação (05/12/2026)
- [ ] Conectar e validar um alerta TradingView B3 real — autorização Cloudflare recusada; nenhuma publicação externa será feita sem autorização.
- [x] FreeLLMAPI: endereço normalizado, teste com limite de 8 s e aviso no chat sem expor segredos; resposta real depende do seu computador e túnel ligados.
- [x] Avaliação demo com custos hipotéticos, queda acumulada e sequência de perdas (testada; leitura real exige login).
- [x] Painel B3 avisa sinal com mais de 5 min, pregão fechado e falha de atualização.
- [x] Intermediário Cloudflare aceita apenas origens oficiais do TradingView e alertas B3 válidos (testado).
- [x] Gráficos ao vivo de WIN e WDO no painel B3 (`B3LiveCharts`): widget TradingView no contrato vigente (contínuo fora da vigência), períodos de 1 a 60 min, horário de Brasília e carregamento só quando o painel abre. Só exibição: não alimenta sinal, risco ou ordem. Publicado em 14/12/2026.

## Publicação e deploy (06/12/2026)
- [x] Alterações pendentes do Lovable publicadas pelo botão **Publicar** (ícones demo/conta real na B3 e cripto, avaliação demo com custos hipotéticos, avisos de sinal B3 e chat com fallback em 8 s).
- [x] `ai-market-analysis` redeployada pela aba **Code** com `_shared/aiRouter.ts` (13.320 bytes) e `_shared/aiDiagnostic.ts` (1.430 bytes), conferidos por SHA-256 (normalizado) contra o commit `f7ef5c8`.
- [x] App publicado validado: demo é o padrão, ícones alternam demo/real, `Rodar 1 ciclo` abriu 1 posição paper sem ordens reais, avaliação demo e avisos do painel B3 renderizam, sem erros de console.
- [x] Diagnóstico real no app publicado: provedor `groq` (fallback), ~0,5 s, sem chaves, URLs ou corpo de resposta.

## Correção dos erros do preview
- [x] Tipos das análises com envelope (`ComprehensiveAIEnvelope`) e falhas tratadas retornando cache/nulo; painel validado por typecheck, lint, Vitest e E2E sem ordens reais
- [x] Painel B3 (mini índice e mini dólar) na Visão geral, com contrato vigente, pregão, stop/alvo em pontos e R$

## Correções de segurança selecionadas
- [x] Restringir leitura de contratos, sinais, ticks e análises B3 e versões de prompts a administradores autenticados, excluindo visitantes
- [x] Validar as cinco permissões: testes no banco para administrador, conta sem autorização, visitante e serviço interno passaram; nova verificação não detecta os cinco alertas e o gerenciador confirmou sua resolução

## Concluído em 27/11/2026
- [x] PR #1 mergeado (`da99e44`); releases `v1.0.0`, `v1.0.1`, `v1.0.2` e `v1.0.3`.
- [x] Autenticação/RLS, 5 migrations aplicadas, Edge Functions deployadas e segredos configurados.
- [x] Aba Pesquisa (somente leitura): tabelas, agente dentro de `ai-market-analysis` e UI com URLs, anexos e ficha estruturada.
- [x] Bloqueios 401/403 da Pesquisa testados; pesquisa real validada por API e pela interface com sessão admin temporária (removida depois). Nenhuma ordem foi executada.
- [x] CI com 7 checks bloqueantes, 7/7 verdes; gitleaks com allowlist dos commits antigos já revogados.
- [x] Chat flutuante validado na UI com URL do repositório: fontes citadas, ficha e persistência no histórico.
- [x] Chat normal com **confirmação explícita** (token HMAC assinado pelo servidor, 5 min) antes de abrir/fechar/ajustar ordens e **modo simulação** (`dry_run`) sem ordens nem escritas. Gates reaplicados na confirmação.
- [x] CI 7/7 verde em `785fa65` (correção do check Deno com `npm ci`); `bybit-trading` redeployada pela aba **Code** (HTTP 201) e smoke test `chat_send`/`dry_run:true` validado em produção: 200, contagens inalteradas e nenhuma ordem.
- [x] `npm audit` sem vulnerabilidades de produção: `react-router-dom` atualizado para `^7.18.7` e `audit:ci` endurecido para `--audit-level=moderate`; typecheck, testes, lint e build verdes.
- [x] Multi-exchange no mesmo `bybit-trading` (sem nova função): Binance, OKX, Bitget, KuCoin e Gate.io em simulação por padrão, com assinantes REST, roteador, token HMAC para ordens reais e opt-in por exchange.
- [x] B3 rodando junto com a Bybit como canal somente de sinais: contratos vigentes `WINZ26`/`WDOZ26`, webhook existente com segredo `B3_WEBHOOK_SECRET`, migration versionada e painel read-only. Nenhuma ordem B3 é enviada.
- [x] Deploy da fase B3/multi-exchange em 27/11/2026: migration aplicada, segredo configurado, `bybit-trading`/`tradingview-webhook` redeployadas pela aba **Code** e CI 7/7 verde em `d40417e`. Smoke tests: 7 venues, `dry_run` sem ordem e webhook com 401 para assinatura inválida/ausente.
- [x] Correção do build de produção: os helpers CJS do Rollup foram isolados em `vendor-helpers`, eliminando o ciclo `react-vendor → charts → react-vendor` que impedia a renderização (`Cannot access 'P' before initialization`). Validado no `vite preview` e no preview do Lovable após o push: painel carrega sem erros no console. CI 7/7 verde em `8853184`.

## Concluído em 28/11/2026
- [x] Rollover B3 por vigência: `b3_contracts` com `WINZ26`/`WDOZ26`, `WDOF27` (desde 02/12) e `WINF27` (desde 17/12); `WINZ25`/`WDOF26` continuam rejeitados. Migration `20261128120000` aplicada e versão registrada.
- [x] Saúde dos provedores de IA: `aiRouter` com no máximo 1 retry em 429/5xx, `Retry-After` com teto curto e circuit breaker exposto pela action `ai_status` (sem chaves, URLs ou segredos). O painel de Observabilidade passou a mostrar o provedor ativo.
- [x] Orçamento de risco no servidor: `-2%`/dia, 5 posições e 20 trades/dia em `autonomousRisk.ts`; `exchangeGateway` exige `riskState` e falha fechada antes de qualquer ordem real. Migration `20261128130000` aplicada, com trigger em `agent_trades` e limpeza de telemetria 30/90 dias.
- [x] Observabilidade proativa: workflow `Daily Smoke` cobre 7 venues, `place_order` em `dry_run`, `ai_status`, webhook B3 sem assinatura (401) e assinada com `confidence:75`, erros de aplicação em 24 h e limpeza controlada. Runbook em `docs/secrets-runbook.md`.
- [x] E2E + acessibilidade: 5 testes Playwright (console, B3/venues, `dry_run`, viewport 390 px e `axe` sem violações críticas/graves) e novo job `test-e2e` no CI, que passa a ter 8 checks bloqueantes.
- [x] Simplificação visual: cabeçalho e resumo enxutos, detalhes secundários recolhidos em `<details>`, rótulos acessíveis e alvos mobile maiores; o robô permanece montado entre abas (`forceMount`).
- [x] Validação local em 28/11: typecheck, `lint:ci` (116 avisos/0 erros), Vitest (20), Bun (132), build, `audit:ci` (0 vulnerabilidades), `deno check` das 3 funções bloqueantes, YAML dos workflows e Playwright (5/5) — todos verdes.
- [x] Migrations aplicadas pelo SQL Editor com versões registradas e functions `bybit-trading`, `tradingview-webhook` e `ai-market-analysis` redeployadas pela aba **Code** com o conteúdo local colado no editor (HTTP 201). Nenhum segredo foi impresso, nenhum PAT foi criado e nenhuma ordem real foi executada.
- [x] CI 8/8 verde no run `46076354002` (`98ef4fa`); `Daily Smoke` verde no run `46077182693`: 7 venues, `dry_run`, `ai_status` sem segredos, webhook B3 sem assinatura 401, 0 erros em 24 h e limpeza com 0 linhas. O primeiro disparo do smoke falhou porque um deploy anterior da aba **Code** ainda continha o código antigo; após colar os arquivos locais no editor e publicar novamente, o smoke passou.

## Lote de 27/11/2026 (concluído e publicado)
- [x] Inventário das Edge Functions registrado em `docs/edge-functions-inventory.md`: 12 funções com chamador ativo, nenhuma exclusão. Pontos de atenção: `ml-auto-corrector` fora do `config.toml`, contrato `predict` divergente e HMAC Bybit duplicado.
- [x] Alertas de falha por issue do GitHub em `ci.yml` e `smoke.yml` (`GITHUB_TOKEN`, `actions/github-script@v8`), sem webhook externo novo.
- [x] Avisos do CI tratados com `actions/checkout@v6`, `actions/setup-node@v5`, `oven-sh/setup-bun@v2` e `actions/github-script@v8`; YAML revalidado.
- [x] Testnets paper `BYBIT_TESTNET` e `BINANCE_TESTNET` no registry/UI: `dry_run` permitido, ordem real bloqueada mesmo com `dry_run:false`, sem credenciais obrigatórias e sem dinheiro real.
- [x] Painel de simulação unificado: 9 venues, badges de Testnet/Sinais/Simulação e botão que sempre força `dry_run:true`.
- [x] `exchange_risk_status` somente leitura (limites de `risk_budgets`, P&L, posições, trades, kill switch e janela UTC) e nova aba **Risco** na Observabilidade, sem chaves/flags/URLs.
- [x] Validação local verde: typecheck, lint (105 avisos/0 erros), 20 Vitest, 90 Bun de risco/exchange + 3 de HMAC, build, `deno check` de `bybit-trading` e YAML dos workflows.
- [x] Commit/push (`7927fa5`), CI 8/8 e deploy da `bybit-trading` pela aba **Code** (HTTP 201). O primeiro smoke (#3) falhou porque o deploy ainda servia 7 venues; após novo deploy confirmado, o smoke #4 passou com 9 venues e `risk_status`.
- [x] Limpeza final dos avisos do CI: `supabase/setup-cli@v3`, `codecov/codecov-action@v7`, `actions/upload-artifact@v7` com `if-no-files-found: ignore`, relatório HTML do Playwright (`open: "never"`) e correção dos `any`/dependências de hook em `BybitPositionsPanel`, `LargeOrdersHistory` e `AntiLossMonitor`. Commit `ee60e10`, CI 8/8 no run `46081037315` e `Daily Smoke #4` verde no run `46081494408`. Issue de alerta #2 comentada e fechada.
- [x] UI de produção (preview Lovable) conferida: 9 venues com badges Testnet/Sinais/Simulação, contratos B3 vigentes e aba **Risco** com limites lidos do servidor, sem chaves, flags de live ou URLs.
- [x] `B3_WEBHOOK_SECRET` configurado no GitHub Actions em 29/11/2026 (00:59 UTC), sem exposição do valor; o `Daily Smoke` #7 confirmou a assinatura B3.

## Modo demo operacional (implementado em 27/11/2026)
- [x] Modo persistente (`trading-demo-mode`): o demo é o padrão (primeiro acesso e reload abrem em paper; só a chave desligada explicitamente vai para a conta real), badge **Demo (paper)** e botão **Rodar 1 ciclo** para teste imediato.
- [x] Ledger paper consistente: margem debitada na abertura, `demo_positions` marcada como fechada com `close_reason`, `demo_trades` com PnL realizado, saldo/PnL gravados com checagem de erro e reset que fecha posições. Alavancagem preservada no `localStorage` (a tabela não tem essa coluna).
- [x] Isolamento total: demo não chama `place_order`, `set_trading_stop`, smart exits, pyramiding, ordens armadas, limpeza de órfãs, sincronização de PnL real nem leitura de saldo real/posições na inicialização (inclusive `useManualTradeTracker`).
- [x] Ciclo demo determinístico: `Rodar 1 ciclo` funciona com o robô parado, ignora horários bloqueados e não depende de crédito de IA; sinal, SL/TP e margem vêm de `planDemoTrade`.
- [x] Gráfico de operações em andamento na aba **Robô**: barras comparativas de PnL aberto por ativo para as posições Demo (paper) e Reais, sem novas chamadas à exchange.
- [x] Correção do ledger demo: aberturas e fechamentos serializados, `id` da posição da UI gravado no banco, update com verificação de linha afetada, PnL não duplicado (o trigger de `demo_trades` já credita a conta) e UI atualizada só após a persistência. E2E confirma que o `demo_positions` não devolve posição aberta após reload.
- [x] Regras puras e testes em `src/lib/demoTrading.ts`/`.test.ts` (margem, PnL, stop antes de take profit, persistência) e E2E que confirma zero ordens reais no demo. Manual em `docs/demo-mode.md`.
- [x] CI/push e productionização validados com aprovação explícita: release `v1.0.7` em `bd77202`, CI #49 e `Daily Smoke` #7 verdes.

## Simplificação visual (concluída em 28/11/2026)
- [x] Organizar navegação, saldo e posições; separar controles do robô e recolher detalhes extras
- [x] Conferir navegação e aparência no celular e computador: preview em largura desktop e em iframe de 390 px (sem overflow horizontal, abas e painel B3/corretores visíveis, zero erros no console)
- [x] Remover rebalanceamento de carteira; navegação verificada em celular e computador, 5 testes E2E passaram sem ordens reais

## Validações que dependem do usuário
- [x] Decisão do usuário em 27/11/2026: manter apenas simulação. O `dry_run` foi validado, mas nenhuma ordem real foi autorizada ou executada; o flag `BINANCE_ENABLE_LIVE` permanece desligado.
- [x] Release `v1.0.5` publicada em 27/11/2026 com aprovação explícita ("publicar tudo"), apontando para `daae3f7`: https://github.com/Budluk/cryptocurrency-trading-dashboard-4935/releases/tag/v1.0.5
- [x] Release `v1.0.4` publicada em 28/11/2026 com aprovação explícita, apontando para `aaa87f9`: https://github.com/Budluk/cryptocurrency-trading-dashboard-4935/releases/tag/v1.0.4
- [x] Release `v1.0.3` publicada em 27/11/2026 com sua aprovação, apontando para `89839e2` (inclui `c757b15`, `785fa65`, `a471a5d`, `2564baf`, `d40417e`, `ae1c80d` e `8853184`)
- [x] Painel de Observabilidade conferido: sem erros de aplicação nas últimas 24 h (o único `ERROR` foi o comando manual de registro da migration, já corrigido)
- [ ] Alertas de "senhas vazadas" — exigem plano Pro do Supabase

## Pendências externas/opcionais
- [x] FreeLLMAPI com endereço público por túnel rápido do Cloudflare (09/12/2026); a URL é temporária e o roteador volta ao Groq/OpenAI/Lovable se o túnel cair
- [ ] Créditos na OpenAI/Lovable para reduzir a dependência do free tier do Groq
- [x] `B3_WEBHOOK_SECRET` configurado no GitHub Actions e validado pelo `Daily Smoke` #7; o teste assinado passou a rodar em vez de ser pulado.
- [ ] `ai_status` exige o JWT da própria função (`verify_jwt = true`); chamada pública não foi habilitada

## Lote operacional (entradas, saídas, lucro, ordens e paper)
- [x] PnL absoluto unificado em `src/lib/tradePnl.ts`: alavancagem define margem, não multiplica lucro; demo e fallback real usam a mesma regra
- [x] Trailing stop no demo: ativa após 0,5% a favor, deixa 0,2% de distância, nunca afrouxa e é persistido antes de decidir a saída
- [x] R:R mínimo das entradas lido de `ROBOT_RISK.minRiskReward` (1,7), sem número mágico no ciclo
- [x] Rota nativa `place_order` da Bybit agora recebe `__risk_state`, então o `checkRiskBudget` server-side não é contornado
- [x] Webhook TradingView em paper por padrão: sem `TRADINGVIEW_ENABLE_LIVE=true`, responde `orderMode:"paper"` e não envia ordem
- [x] Migration `20261128140000_demo_ledger_versioning.sql`: `demo_trades` com RLS por usuário e trigger de crédito criado somente se não houver outro trigger
- [x] Migration `20261128140000_demo_ledger_versioning.sql` aplicada; RLS validada com `supabase/tests/selected_read_permissions.sql` e política anônima legada removida pela migration `20261128150000_demo_trades_revoke_anonymous.sql`.
- [x] Lote publicado: commits `8229b11` e `bd77202`, CI #49, deploy de `tradingview-webhook`/`bybit-trading` e release `v1.0.7` Latest; `Daily Smoke` #7 verde.

## Fechamento operacional (29/11/2026 UTC)
- [x] `B3_WEBHOOK_SECRET` rotacionado no Supabase (00:55 UTC) e atualizado no GitHub Actions (00:59 UTC), sem expor o valor; `tradingview-webhook` redeployado.
- [x] `Daily Smoke` #7 verde (`46209107668`): webhook B3 assinado `ignored`, `place_order` em `dry_run` e 0 erros de aplicação.
- [x] Release `v1.0.7` permanece Latest em `bd77202`; CI #49 verde e nenhuma ordem real executada.

## Sinal antes da operação na B3 (07/12/2026)
- [x] Cartões de mini índice e mini dólar mostram o sinal pré-entrada e um botão **Simular entrada** que só abre a posição paper depois da confirmação com entrada, stop, alvo, risco e R:R.
- [x] A simulação é local (por navegador), separada do ledger demo em USDT; não envia ordem, não altera `b3_signals` e bloqueia sinal antigo, contrato vencido, pregão fechado ou atualização indisponível.
- [x] Testes: regras puras de sinal/risco/storage em `src/lib/b3Paper.test.ts` (8) e E2E do fluxo de confirmação com relógio fixo em pregão, sem `place_order`.

## Conexão segura TradingView B3
- [x] Scripts de relay com assinatura HMAC v1 adicionados em `relay/` (`cloudflare-worker.js`, `relay-b3.mjs` e README), sem segredo no código.
- [x] `tradingview-webhook` com HMAC v1 (`X-B3-Timestamp` + `timestamp.corpo`) redeployada pela aba **Code** em 04/12/2026; requisição sem assinatura e com assinatura falsa retornam 401.
- [x] `Daily Smoke` atualizado para assinar `timestamp.corpo` e enviar `X-B3-Timestamp`, evitando falha do passo assinado.
- [ ] Criar a conta/Worker Cloudflare, configurar `B3_WEBHOOK_SECRET` no relay e usar a URL do Worker no TradingView; depois validar um alerta real no painel.

## Chat com gráfico ao vivo (01–02/12/2026)
- [x] Card "Operação ao vivo" no chat com velas da Bybit, somente leitura (`d3e13cf`).
- [x] Posição real via `get_positions`, regime EMA 8/21, RVOL, ATR e volume (`18dc1bf`).
- [x] Timeframes 1m/5m/15m, tooltip OHLCV, distâncias, risco em USDT, cópia da ficha e estado encerrado (`541d4e3`).
- [x] Abertura simulada (`dry_run`) também ganha o card "Simulação ao vivo", sem consultar posições reais (`8f5b330`).
- [x] `bybit-trading` redeployada pela aba **Code** em 02/12/2026; o conteúdo publicado foi conferido por hash contra o commit `8f5b330`. Nenhum segredo foi impresso ou criado.
- [x] Lógica da operação ativa extraída para `src/lib/activeTrade.ts` e coberta por 10 testes (executada x simulada, fechamento por símbolo, stop ajustado e entrada estimada).
- [x] Card do chat confere stop, alavancagem e R:R contra os limites do robô (`src/lib/tradeRiskChecks.ts`, 9 testes): selo verde/vermelho por item, oculto quando a entrada é estimada, e o mesmo resumo entra na ficha copiada.
- [x] Teste de componente do card cobre selos aprovado/reprovado, entrada estimada e ausência de `get_positions` na simulação (`TradeLiveChart.test.tsx`, 5 testes).
- [x] E2E do modo demo estabilizado: a fronteira "depois do demo" passou a ser marcada após o estado demo assentar, eliminando a corrida com uma leitura `get_positions` em voo.
- [x] Validação: `typecheck`, `lint:ci` com 0 avisos, 66 testes, build e E2E 6/6 verdes. Nenhuma ordem real executada.
- [x] Timeout do E2E ajustado em 07/12/2026: o cenário demo cria conta anônima e faz várias idas ao Supabase, então ganhou limite próprio de 180 s (demais testes ficam com 90 s) e espera o saldo demo carregar em vez de `waitForTimeout`; commit `182ea10` com CI 8/8 verde.

## Diagnóstico da IA no chat
- [x] Botão manual de diagnóstico no chat com provedor, fallback, tempo e tentativas (via `ai-market-analysis`/`research_ai_diagnostic`, sem gateway gerenciado e sem vazar segredos).
- [x] Validação local: typecheck/lint/Vitest/build/E2E verdes e publicação no Lovable (https://cryptocurrency-trading-dashboard-4935.lovable.app/).
- [x] Deploy manual da `ai-market-analysis` pela aba **Code** em 04/12/2026, incluindo `_shared/aiRouter.ts`, `_shared/aiDiagnostic.ts` e `_shared/researchAgent.ts`.
- [x] Diagnóstico liberado a qualquer sessão autenticada (o botão fica no chat; a aba **Pesquisa** continua restrita a administradores) e com 64 tokens para modelos de raciocínio não devolverem conteúdo vazio.
- [x] Resposta real validada no app publicado: `success=true`, provedor `groq` (fallback), `freellmapi` com falha de conexão, ~0,4 s, sem chaves, URLs ou corpo de resposta.

## Sinais B3 antes da entrada
- [x] Painel B3 mostra compra/venda, entrada prevista, stop, alvo e horário para WIN/WDO, filtrando apenas sinal não executado do contrato vigente (`latestB3PreEntry`), com badge “Sem execução” e histórico; testes em `src/lib/b3Contracts.test.ts` (9 testes). (commit `9fa0ab0`)

## Relay Cloudflare do TradingView B3 (12/12/2026)
- [x] Worker `b3-tradingview-relay` publicado em https://b3-tradingview-relay.lucasbudniak0013.workers.dev (conta Cloudflare ff7c53216088a06e0faf8d73d90cf90f); GET responde 200 e POST so aceita os IPs oficiais do TradingView.
- [x] `B3_WEBHOOK_SECRET` rotacionado nos dois lados (Cloudflare Worker e Supabase Edge Functions) em 12/12/2026, sem o valor passar pelo chat.
- [x] Teste ponta a ponta assinado: Worker -> `tradingview-webhook` respondeu 200 e o sinal de teste foi descartado por estar fora do pregao (sabado); `b3_signals` segue com 0 linhas.
- [x] Allowlist temporaria do IP de teste revertida com rollback para a versao `1d2a8557`; o IP de teste recebe 403 e o Worker mantem apenas os IPs oficiais.
- [ ] Alerta real no TradingView apontando para a URL do Worker (depende de criar o alerta no TradingView; o app nao gera sinal B3 sozinho).

## Fechamento do relay B3 e sincronizacao do segredo (12/12/2026)
- [x] `B3_WEBHOOK_SECRET` rotacionado de novo e sincronizado nos tres cofres (Cloudflare Worker, Supabase e GitHub Actions), sem o valor no chat; o GitHub exigiu modo sudo e o secret foi atualizado em 12/12/2026.
- [x] `Daily Smoke` #21 (manual, commit `e43cf30`) verde em 13 s: `webhook B3 sem assinatura: 401` e `webhook B3 assinado: ignored`, provando que GitHub Actions e Supabase usam o mesmo segredo.
- [x] Teste do Worker com o segredo novo: POST de IP permitido respondeu `{"received":true}` (200), confirmando o HMAC do Worker contra o Supabase; `b3_signals` seguiu com 0 linhas (sabado, fora do pregao).
- [x] IP de teste removido do codigo no Quick Editor; versao `2eb4c5b1` ativa com a allowlist original e o segredo novo; o IP de teste recebe 403 e o GET responde 200.
- [ ] Alerta real no TradingView apontando para https://b3-tradingview-relay.lucasbudniak0013.workers.dev/ (depende de criar o alerta no TradingView).

## Validacao pos-rotacao do segredo (13/12/2026)
- [x] `Daily Smoke` #22 agendado (12:00 UTC) verde em 12 s com `webhook B3 assinado: ignored`, confirmando o segredo rotacionado tambem no caminho agendado (run 49063636203).
- [x] `b3_signals` com 0 linhas; Worker GET 200 e POST de IP nao autorizado 403; app publicado carrega com painel B3 (WINZ26/WDOF27) e botoes Simular entrada.
- [x] Checagem somente leitura no chat: kill switch inativo, blacklist vazia, top 5 por giro e BTCUSDT 15m com gate bloqueado por RVOL 0,36 (< 1,5); nenhuma ordem executada.
- [ ] Alerta real do TradingView apontando para a URL do Worker (pendente do usuario).

## Revalidacao de seguranca (13/12/2026)
- [x] Sondas anonimas nas 10 funcoes de trading/ML/mercado retornam 401; `tradingview-webhook` sem assinatura retorna 401.
- [x] Auth: Site URL em https://cryptocurrency-trading-dashboard-4935.lovable.app e 14 redirect URLs permitidas; SMTP custom segue desligado.
- [x] Diagnostico da IA: `freellmapi` com network_error e fallback `groq` success em 374 ms, sem vazar chaves, URLs ou corpo.
- [ ] 2FA do GitHub: fluxo iniciado em 13/12/2026 (exige codigo do app autenticador e codigos de recuperacao salvos).
- [ ] SMTP proprio e alerta real do TradingView (pendentes de credencial/alerta do usuario).

## Endurecimento de autenticacao (13/12/2026)
- [x] Login anonimo desativado no Supabase: `/auth/v1/signup` agora retorna 422 `anonymous_provider_disabled`.
- [x] Limpeza: 713 usuarios anonimos e 713 profiles correspondentes removidos; restaram 4 contas reais e 0 anonimas.
- [x] Senha minima elevada para 10 caracteres e expiracao do OTP de e-mail reduzida para 3600 s (era 86400).
- [x] `.env.example` com `VITE_SUPABASE_ANONYMOUS_SIGNIN=false`; texto do AutoTraderSettings nao menciona mais login anonimo.
- [x] Qualidade local: `typecheck`, `lint:ci`, 85 testes, `build` e `npm audit` (0 vulnerabilidades).
- [x] App publicado recarregado logado, painel B3 (WINZ26/WDOF27) e 3 botoes Simular entrada; `b3_signals` segue com 0 linhas.
- [ ] Dependabot alerts do GitHub: o botao Enable da UI nao disparou POST; ativar manualmente em Settings > Advanced Security.
- [ ] 2FA do GitHub: sudo concluido e QR exibido em 13/12/2026; falta escanear no app autenticador e informar o codigo de 6 digitos.
- [ ] Revisar contas admin: hoje ha 3 (lucasbudniak@gmail.com, lucasbudniak0013@gmail.com, budniaklucas90@gmail.com); manter somente a ativa se as demais nao forem usadas.

## Advisor de seguranca (13/12/2026)
- [x] Advisor caiu de 39 para 7 avisos e 0 erros depois do endurecimento de privilegios.
- [x] 22 funcoes publicas deixaram de ser executaveis por anon (demo, triggers e helpers).
- [x] `authenticated` mantem apenas `calculate_trading_performance`, `demo_open_position`, `demo_close_position`, `demo_reset_account`, `demo_owner` e `has_role`.
- [x] `check_user_exists` e `encrypt_exchange_key` revogadas tambem de `authenticated` (fecha enumeracao de e-mail e criptografia via RPC).
- [x] `search_path` fixo em `update_real_accounts_updated_at` e `update_funding_operations_log_updated_at`.
- [x] Migration `20261213120000_harden_anon_execute_privileges.sql`; sondas anon em `check_user_exists` e `demo_reset_account` retornam 401 permission denied.
- [x] App publicado recarregado logado, painel B3 e demo sem erros de console apos as revogacoes.
- [ ] Avisos restantes: leaked password protection (exige plano Pro) e patch de versao do Postgres (upgrade gerenciado).
- [x] `Daily Smoke` #23 manual (run 49108193905) verde em 16 s depois das revogacoes: `webhook B3 assinado: ignored`, `place_order: simulado, reason=dry_run`, `bot_errors (24h): 0` e `b3_signals` com 0 linhas.

## Simulacao B3 com resultado, risco e avisos (16/12/2026)
- [x] Encerrar simulacao B3 com preco de saida: calcula pontos, R$, R:R realizado e resultado (alvo/stop/manual) em `b3SimulationResult` e guarda no historico local (`closeB3Simulation`); "Descartar" continua removendo sem resultado.
- [x] Estatisticas das simulacoes encerradas no painel: encerradas, acertos/erros, taxa de acerto, resultado liquido, media por trade e R:R medio (`b3SimulationStats`), com aviso de resultado teorico sem custos.
- [x] Dimensionamento por risco de 0,5% do capital (`b3ContractSizing`): campo de capital no dialogo de confirmacao, teto de 20 contratos e aviso quando o stop passa de 0,5% do preco.
- [x] Aviso de vencimento do contrato ativo (`contractExpiry`) nos ultimos 3 dias e teste que garante continuidade da agenda de contratos.
- [x] Aviso de sinal novo utilizavel no painel B3 (toast + bipe opcional que pode ser silenciado), sem depender de e-mail.
- [ ] SMTP proprio, alerta real do TradingView, Dependabot, 2FA e revisao de contas admin seguem pendentes de acao/credencial do usuario.

## Simulacao B3 persistente na conta (20/12/2026)
- [x] Tabela `public.b3_paper_trades` (migration `20261220120000_b3_paper_trades.sql`): simulacao paper B3 por usuario, vinculo `signal_id`, resultado e RLS restrita a administradores autenticados (`anon` sem acesso; `auth.uid()` apenas).
- [x] Funcao `public.b3_claim_signal(uuid)` marca `b3_signals.executed = true` de forma atomica; um sinal so origina uma simulacao.
- [x] `B3Panel` salva/conserta no servidor (`b3PaperRemote.ts`): confirmar consome o sinal e insere a simulacao; encerrar e descartar atualizam o servidor; `localStorage` vira espelho/reserva e registro so-local (`savedToAccount` ausente) continua funcionando offline.
- [x] Migration aplicada no SQL Editor: admin le `b3_paper_trades` (200, vazio), `b3_claim_signal` com id inexistente retorna `false`, `anon` recebe 401 em leitura e na RPC. Privilegios endurecidos: `revoke all` de `public, anon, authenticated` e `grant` so de select/insert/update/delete para `authenticated` (e `service_role`).
- [x] Publicado no Lovable (bundle `index-Cl0T3obZ.js`, botao "Publicar alteracoes" apos o push). Validado no app publicado com sessao admin e sinal sintetico: `b3_claim_signal` retornou `true` na primeira e `false` na segunda chamada, `executed` virou `true`, insert/update/delete em `b3_paper_trades` funcionaram e o painel exibiu a simulacao aberta e depois o resultado (R$ 520,00, 1:2) lidos do servidor. Dados de teste removidos (0 sinais, 0 trades) e espelho local limpo.
- [x] Verificacao local apos as mudancas: `tsc` 0, `eslint` 0, 29 testes Vitest verdes (3 arquivos).
- [ ] Ainda falta: alerta real do TradingView, feriados B3, limites diarios no paper, saida automatica por stop/alvo, notificacao com app fechado.

## Agenda B3 corrigida, feriados, limites e saida automatica (21/12/2026)
- [x] Agenda de contratos corrigida em `src/lib/b3Contracts.ts` e espelhada em `supabase/functions/_shared/exchangeRegistry.ts`: o WIN vence na quarta mais proxima do dia 15 dos meses pares (letras G, J, M, Q, V, Z) e o WDO no primeiro dia util; 56 contratos gerados de 2026 a 2029; `WINF27` (incorreto) removido. Depois de `WINZ26` (ate 16/12/2026) o vigente e `WING27` (17/12/2026 a 17/02/2027) e o WDO vigente e `WDOF27` (02/12/2026 a 04/01/2027).
- [x] Feriados da B3 (`B3_HOLIDAYS` 2026-2029: nacionais, Carnaval, Sexta-feira Santa, Corpus Christi, 24 e 31/12) e Quarta-feira de Cinzas com abertura as 13:00 (`B3_LATE_OPEN_DAYS`); `isB3TradingDay`/`isB3TradingWindow` aplicados no webhook e no gate do painel; mensagem de fora do pregao cita dias uteis e Cinzas.
- [x] Migration `20261220140000_b3_contract_schedule.sql` aplicada no SQL Editor: `b3_contracts` com 56 linhas, sem `WINF27`, e 2 contratos vigentes em 21/12/2026 (`WING27`, `WDOF27`).
- [x] Limites do paper B3 (`b3PaperLimits` e `b3SimulationGate` em `b3Paper.ts`): 1 simulacao aberta por ativo, 5 posicoes, 20 trades/dia, perda diaria de 2% do capital, pausa de 3 h apos 3 perdas seguidas, blacklist do ativo no dia (3 stops seguidos ou taxa de acerto < 35% com 5+ encerradas) e janela de baixa liquidez 10h-10h59 BRT (13 UTC) bloqueada.
- [x] Saida automatica do paper (`b3AutoCloseSimulations`): le `b3_ticks` gravados pelo webhook depois da abertura e encerra no primeiro tick que toca stop ou alvo (stop prioritario, preco no nivel do stop/alvo, `closedAt` no horario do tick); o preco e o do alerta, nao cotacao ao vivo.
- [x] Notificacao do navegador (Notification API, botao sino no cabecalho do painel B3) quando sinal novo utilizavel chega com a aba em segundo plano; push com app fechado segue pendente (exige VAPID/servidor ou SMTP proprio).
- [x] E2E com stub de `b3_ticks` (`e2e/dashboard.spec.ts`) e smoke workflow com `WING27`.
- [x] Verificacao local (21/12/2026): `tsc` 0, `eslint` 0, suite Vitest completa verde (16 arquivos, 116 testes; B3: `b3Contracts` 16, `b3Paper` 22, `b3PaperRemote` 3) e 17 testes `bun:test` do servidor verdes (`exchangeRegistry` 9, `b3Signals` 8, via shim Node+esbuild por nao haver bun instalado); o teste do WDO usava 20/11/2026, que virou feriado, e passou para 19/11/2026.
- [x] `tradingview-webhook` redeployada pela aba **Code** com `_shared/b3Signals.ts` e `_shared/exchangeRegistry.ts` atualizados; sonda anonima sem assinatura continua retornando 401.
- [x] App republicado no Lovable pelo botao **Publicar alteracoes** (bundle `index-B8hO2aqr.js`, depois `index-pj2u4e_E.js`): painel B3 exibe `WING27`/`WDOF27`, resumo de limites do dia e botao de sino; "Simular entrada" desabilitado com pregao fechado (02:33 BRT de 21/12).
- [x] Teste E2E em producao com dados sinteticos: simulacao `WING27` aberta via REST admin e tick de 130.300 inserido em `b3_ticks`; o painel fechou sozinho a simulacao no alvo (300 pts, R$ 120,00 com 2 contratos), gravou `closed_at`/`exit_price`/`outcome=target`/`result_brl=120` em `b3_paper_trades` e no espelho local, e mostrou o resultado nas estatisticas. Depois removeu-se a simulacao, o tick e o espelho local (tabelas vazias).
- [x] Ajuste: o sino so aparece ativo com permissao do navegador ja concedida (padrao desligado, nao mais ligado sem permissao).
- [x] Sinal no painel com entrada e saida: o cartao mostra `Entrada` (preco), `Saida stop` e `Saida alvo` (preco, pontos e valor em reais por contrato), `Risco : retorno`; a simulacao aberta mostra saida stop/alvo com o valor total dos contratos e o dialogo de confirmacao mostra os precos de stop/alvo e o valor por contrato.
- [x] Validado no app publicado (`index-pj2u4e_E.js`, 11:44 BRT de 21/12) com sinal sintetico `WING27` compra 130.000 / stop 129.800 / alvo 130.300: cartao exibiu `Entrada 130.000`, `Saida stop 129.800 · 200 pts · -R$ 40,00/contrato`, `Saida alvo 130.300 · 300 pts · R$ 60,00/contrato`, `Risco : retorno 1 : 1,5` e sino como "Ativar notificacoes do navegador" (padrao desligado). Sinal sintetico removido; `b3_signals`, `b3_ticks` e `b3_paper_trades` de volta a 0 linhas e espelho local `[]`.
- [ ] Notificacao com o navegador/app fechado e alerta real do TradingView seguem pendentes (VAPID/SMTP e criacao do alerta pelo usuario).

## Cotacoes e graficos reais do Profit Pro via RTD + B3 no chat (22/12/2026)
- [x] RTD do Profit Pro validado de ponta a ponta: exportacao RTD ativa, `DDEV2.json` com `WING27_F_0`/`WDOF27_F_0`, topicos `ULT/ABE/MAX/MIN/FEC/VAR/NEG/HOR` (mais `VARPTS`); `OCP`/`OVD` e `VOL` descartados (semantica incerta).
- [x] Bridge local em C#/.NET Framework 4 (`tools/profit-rtd-bridge/Bridge.cs`, `build.cmd`, `run.cmd`, `README.md`): COM `IRtdServer`/`IRTDUpdateEvent` + REST do Supabase; heartbeat de `b3_quotes` a cada 30 s mesmo sem mudanca de preco, reconexao RTD a cada 5 min, candles de 1 min so no pregao (seg-sex 09:00-18:35 BRT, feriados/Cinzas tratados), `--force-candles` so para teste. Segredo `service_role` fica apenas em `%USERPROFILE%\.config\profit-b3-bridge\bridge.env` (fora do Git).
- [x] Migration `20261221233000_b3_profit_rtd_market_data.sql` aplicada no SQL Editor: tabelas `b3_quotes` e `b3_candles_1m` com checks, indices, RLS admin-read (`has_role(auth.uid(),'admin')` e nao anonimo), grant/policy `service_role` e trigger de `updated_at`; `types.ts` atualizado.
- [x] `src/lib/b3MarketData.ts` (mapeamento, agregacao 1/5/15/60 min, bounds, formatadores BRT, frescor do bridge) com 9 testes verdes; `B3CandlestickChart.tsx` em SVG puro (candles, atividade por delta de `NEG`, eixos, crosshair, tooltip, resumo acessivel); `B3LiveCharts.tsx` com fonte padrao Profit Pro, toggle TradingView, intervalos, cartao de cotacao e selo "bridge ativo"/"sem atualizar ha X".
- [x] Verificacao local: `tsc` 0, `eslint` 0 nos arquivos alterados, `vitest` 9/9, `vite build` ok; commit `248cd09` no `main` com push.
- [x] Publicado no Lovable (botao "Publicar alteracoes", bundle `index-CZSWtBUJ.js`) e validado no app publicado: cartoes WING27/WDOF27 com OHLC/negocios, grafico de candles com tooltip, intervalos 1/5/15/60 min (1 h agregou 20 candles em 3), toggle TradingView funcionando e console sem erros.
- [x] Candles sinteticos de preview (`source='synthetic-test'`) removidos: `b3_candles_1m` com 0 linhas; historico real comeca a ser gravado no proximo pregao (23/12/2026 09:00 BRT).
- [x] Bridge iniciado em background oculto (`bin\\bridge.exe`, PID 8512) e validado: apos o reinicio da maquina o RTD do Profit voltou com `Access violation`/`80080005` ate fechar e reabrir o Profit Pro; com o Profit reaberto o bridge reconectou (21:19 BRT), gravou `WING27` 168.065 (-1,30%) e `WDOF27` 5.664 (+0,28%) e o app publicado passou a exibir "Profit Pro RTD · bridge ativo" com heartbeat renovado.
- [x] Chat do app com B3 somente leitura em `supabase/functions/_shared/tradingChat.ts`: ferramentas `get_b3_market`, `get_b3_signals`, `get_b3_paper_trades`, `get_ticker`/`get_indicators` redirecionados para B3 quando o simbolo e WIN/WDO, e recusa explicita (`B3_REFUSAL`) de `execute_order`/`execute_close`/`execute_set_stop` com simbolo B3 antes de tocar na Bybit ou gerar confirmacao; prompt `CHAT_TOOL_ADDENDUM` atualizado. Testes `tradingChat.test.ts` 12/12 verdes (runner Node+esbuild), incluindo simbolos B3 atuais/vencidos/sufixados, recusa e valor do ponto.
- [x] `bybit-trading` redeployada pela aba **Code** do Dashboard (arquivos `../_shared/tradingChat.ts` e `../_shared/autonomousPrompt.ts` atualizados e botao "Deploy updates"; "Last deployed a minute ago" confirmado). Sonda anonima sem JWT continua retornando 401. Validado em producao com sessao admin e `dry_run=true`: "Use get_b3_market..." devolveu WING27 168.065 (-1,30%) e WDOF27 5.664 (+0,28%) lidos de `b3_quotes`; pedido de ordem real WING27 nao gerou confirmacao nem acao (`simulated: []`).
- [x] Corrigido bug pre-existente do modo `dry_run` do chat: a mensagem atual nao era gravada nem incluida no prompt, entao o modelo respondia so ao historico antigo; agora ela entra em `history` antes de montar as mensagens (sem gravar no banco).
- [ ] Ordens reais da B3 pelo chat/Profit seguem bloqueadas: o Profit Pro instalado nao tem `ProfitDLL.dll` (pasta `AppData\Roaming\Nelogica\Profit` so tem `MetaLib.dll`/`WebView2Loader.dll`), e a boleta mostra "Senha nao validada" (senha de negociacao precisa ser digitada pelo usuario no proprio Profit Pro). Caminhos: (1) contratar/ativar ProfitDLL com a CM Capital e implementar envio no bridge via tabela de ordens confirmadas; (2) fluxo assistido (app prepara os dados da ordem e o usuario envia manualmente no Profit Pro). Nenhuma ordem real foi enviada nem testada.
- [x] Tendencia intradiaria e noticias relevantes no painel B3: `src/lib/b3TrendNews.ts` (`b3IntradayTrend` a partir de `b3_quotes`: variacao vs fechamento anterior, preco vs abertura e posicao na faixa do dia; `fetchB3News` chama a action `b3_news`) com 4 testes; `src/components/B3TrendNews.tsx` exibe os dois cartoes de vies (alta/baixa/lateral) e lista de manchetes com fonte e horario, atualizada a cada 5 min, dentro de `B3LiveCharts.tsx`.
- [x] Agregador de noticias na edge function (`supabase/functions/_shared/tradingChat.ts`): `fetchB3News` le feeds RSS publicos (InfoMoney, Bora Investir/B3, Money Times, UOL Economia, Folha Mercado, G1 Economia) com timeout de 7 s, valida URLs publicas, desembrulha links de redirecionamento, filtra por palavras-chave de mercado no titulo, deduplica e limita 3 por fonte; nunca devolve corpo de erro de upstream. Action `b3_news` em `bybit-trading/index.ts` (atras de `requireAdmin`) e ferramenta `get_b3_news` no chat; `webSearchFetch` deixou de expor `HTTP <status>` ao usuario.
- [x] Deploy de `bybit-trading` pela aba **Code** (arquivos `tradingChat.ts`, `autonomousPrompt.ts`, `aiRouter.ts`, `index.ts`; "Deploy updates") e validado em producao com sessao admin: `b3_news` retornou 12 manchetes relevantes das 6 fontes; chat `dry_run` de "tendencia e noticias" citou WING27 168.065 (-1,30%), WDOF27 5.664 (+0,28%) e as noticias com fonte/horario, sem gerar confirmacao de ordem.
- [x] Acertos pos-deploy: `readFeedText` decodifica o feed pelo charset declarado (Folha usa ISO-8859-1), eliminando acentos corrompidos; a relevancia passou a olhar so o titulo (o rotulo de secao "Mercado" nao infiltra mais materias fora do tema); `autonomousPrompt` exige usar o simbolo real retornado por `get_b3_market`. `tradingChat.ts` redesdeployado e revalidado (0 titulos com caractere de substituicao); sonda anonima sem JWT continua 401.
- [x] Frontend republicado no Lovable apos o push (`index-C6104aku.js` contem `Tendência do dia`, `Notícias relevantes` e `b3_news`) e validado no app publicado: cards WING27 "Viés de baixa" (168.065, -1,30%) e WDOF27 "Viés de alta" (5.664, +0,28%), 12 manchetes com fonte e horario em BRT; `vitest` 129/129, `tsc` 0, `eslint` 0, `vite build` ok.
- [x] Primeiro pregao com o bridge em tempo real (23/12/2026): o Profit Pro foi reaberto (PID 10332), o bridge reiniciado e o `RefreshData`/`UpdateNotify` finalmente validado com mercado aberto. Achado: o `RefreshData` retorna `object[2, N]` com `data[0, i]` = topico e `data[1, i]` = valor; o codigo antigo achatava a matriz em ordem de linha e cruzava topicos com topicos, gravando precos corrompidos (`price` 8/19) em `b3_quotes` e 10 candles invalidos. Corrigido em `tools/profit-rtd-bridge/Bridge.cs` (`Refresh` le as duas linhas corretamente, com fallback `[N, 2]`; `UploadQuotes`/`UploadCandles` fazem um POST por linha para evitar `PGRST102` "All object keys must match" quando bid/ask/trades faltam em um contrato; flag `--diag-refresh` para diagnostico). Candles invalidos (12:50-12:54Z) apagados via REST; `b3_quotes` passou a mostrar WING27 ~168.510-168.575 (+0,27%) e WDOF27 ~5.650 (-0,25%) com `updated_at`/`quote_time` de 23/12 e candles reais de 1 min gravados a partir de 12:59Z (09:59 BRT) em `b3_candles_1m` (~7 por contrato; sem buraco de dados validos apos a correcao). Sem ordens reais.

## Redesign visual do painel B3 e simulacao/entrada paper pelo chat (23/12/2026)
- [x] Redesign visual local nos componentes B3 (`B3CandlestickChart.tsx`, `B3LiveCharts.tsx`, `B3TrendNews.tsx`, `B3Panel.tsx`, `Index.tsx`, `index.css`): eixo de preco a direita, grade, linha do fechamento anterior, marcador/etiqueta do ultimo preco, crosshair com tooltip OHLC/variação/negócios, `QuoteSummary` completo, cartoes de tendência e notícias em 2 colunas, controles segmentados, grade `lg:grid-cols-2` e cartoes de sinal pre-entrada. Validacao local: `tsc` 0, `eslint` 0, `vitest` 13/13, `vite build` ok e previa Playwright sem erros de console.
- [x] Chat B3 com backtest e entrada paper em `supabase/functions/_shared/tradingChat.ts` e `autonomousPrompt.ts`: `simulate_b3_entries` (backtest determinístico sobre `b3_candles_1m`, 4 estrategias, stop maximo de 0,5% do preco, risco 0,5% do capital, kill switch de 3 perdas, limite diario de 2%, contagem de lacunas/candles invalidos) e `open_b3_paper_trade` (espelha os gates de `b3Paper.ts`: contrato vigente, pregao, janela de baixa liquidez, cotacao RTD fresca, confianca minima de 80%, stop/alvo/R:R, limites diarios, 1 posicao aberta por ativo, confirmacao assinada). `CONFIRM_TOOLS` inclui `open_b3_paper_trade` sem alterar `EXEC_TOOLS`, mantendo `B3_REFUSAL` para `execute_*` em WIN/WDO antes da confirmacao. 4 novos testes `bun:test` em `tradingChat.test.ts` e validacao integrada com candles reais (8 backtests, 9 casos de bloqueio, recusa B3 real, sessao e contratos vigentes).
- [x] `bybit-trading` redeployada pela aba Code do Dashboard (hash final do prompt `907521150` e de `tradingChat.ts` `2518138141`); validado no app publicado: "fazer simulacao para ver se as entradas nao dao erro ou muito loss" chama `simulate_b3_entries` sem pedir parametros e retorna WING27 3 entradas (1 acerto, 2 stops, 1 aberta, liquido +R$ 4, pior perda -R$ 30, drawdown -R$ 56) e WDOF27 2 entradas (1 acerto, 1 stop, 1 aberta, liquido R$ 0, pior perda -R$ 30, drawdown -R$ 30), 0 lacunas e 0 candles invalidos; "entrar na b3 pelo chat do app" gerou confirmacao explicita "SIMULAR ENTRADA COMPRA 1x WING27 (paper, sem ordem real)" e, ao confirmar, o servidor bloqueou com "SIMULAÇÃO NÃO LIBERADA: Pregão fechado (09:00–17:50 BRT) — não é entrada atual. Nenhuma ordem foi enviada e nada foi gravado."; pedido de ordem real WING27 recusado sem confirmacao. `b3_paper_trades` e `b3_signals` seguem vazias.
- [x] Correcao do build de desenvolvimento no Lovable: faltava um `</div>` fechando o container interno do cartao de sinal em `src/components/B3Panel.tsx` (`tsc`/`vite build --mode development` apontaram linha 565/804). Corrigido, validado com `tsc` 0, `eslint` 0, `vitest` verde e `vite build` (producao e development) ok.
- [ ] Entrada paper pelo chat só libera no próximo pregao util (24/12 e feriado); nao ha garantia de nao levar loss — stop obrigatorio, risco 0,5%/trade, -2%/dia, pausa apos 3 perdas, 1 contrato, sem martingale; testar primeiro no simulador do Profit Pro. Ordens reais B3 seguem bloqueadas sem ProfitDLL/licenca Nelogica e senha validada no Profit Pro.
