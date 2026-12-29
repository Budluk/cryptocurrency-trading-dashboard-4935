# Ordens reais B3 (WIN/WDO) — ProfitDLL + fluxo assistido manual

> **Aviso:** ordens reais usam dinheiro de verdade e podem dar prejuízo. Não existe
> garantia de lucro nem de "não levar loss". Teste primeiro no **simulador do
> Profit Pro** e comece com 1 contrato. O chat do app **nunca** envia ordem real e
> **nunca** pede senha, chave ou senha de roteamento.

Desde 27/12/2026 o painel B3 tem a seção **"Ordens reais (WIN/WDO)"** (dentro da aba
B3, sem aba nova), com **duas trilhas** e **desligadas por padrão**:

| Trilha | Quem envia | Quando usar |
|---|---|---|
| **Assistido manual (Profit Pro)** | Você, na boleta do Profit Pro | Sempre disponível. O app monta o ticket (contrato vigente, lado, entrada, stop, alvo, 1 contrato), você envia no Profit Pro e registra execução e saída no app. |
| **ProfitDLL (automático)** | Bridge local em `tools/profit-rtd-bridge` | Só habilitada com `B3_REAL_TRADING=true` no `bridge.env` **e** ProfitDLL.dll licenciada pela Nelogica com roteamento **e** login/roteamento/corretora conectados. |

Em ambas o app **não** move dinheiro sozinho: nada acontece sem você preencher,
revisar e marcar o checkbox de confirmação de risco. O servidor reaplica todas as
travas na RPC `b3_create_real_order`.

## Travas (cliente + servidor + bridge)

- **1 contrato por ordem**, sem martingale; **1 ordem aberta por usuário**.
- **Stop loss obrigatório** do lado certo e **≤ 0,5% do preço de entrada**.
- **Risco ≤ 0,5% do capital** informado (capital entre R$ 100 e R$ 10.000.000).
- **Perda diária de 2%** do capital (resultado bruto realizado no dia, BRT): bloqueia
  novas ordens até o próximo dia.
- **Kill switch:** pausa de **3 h** após **3 perdas seguidas**.
- **Preços no tick** do ativo (WIN múltiplo de 5; WDO múltiplo de 0,5) e **contrato
  vigente** da agenda oficial (`b3_contracts`): em 28/12/2026, `WING27` e `WDOF27`.
- **Pregão aberto**: dias úteis, feriados B3, 09:00–17:50 BRT (Cinzas abre 13:00).
- **Trilha ProfitDLL** exige bridge com heartbeat ≤ 60 s, `real_trading_enabled`,
  DLL carregada, login conectado, roteamento ativo e corretora conectada.
- **Confirmação explícita** com checkbox no diálogo de revisão; `confirmed_by_user`
  também é conferido pelo bridge antes do envio.
- **Sem senhas no app/banco/chat**: chave, usuário, senha de login e senha de
  roteamento ficam somente em `%USERPROFILE%\.config\profit-b3-bridge\bridge.env`.
  Senha de roteamento **não é** a senha de login (usar a errada faz o pedido ser
  descartado sem rejeição).

O bridge **só envia e cancela a ordem de entrada**. Depois de executada, a posição é
sua: o bridge **não** envia stop automático nem zeragem (`SendZeroPositionV2` não é
usado). Cadastre o stop manualmente no Profit Pro e registre a saída no app para
calcular o resultado bruto de referência.

## Trilha manual (funciona sem ProfitDLL)

1. Abra o app como admin, aba B3 → **Ordens reais (WIN/WDO)**.
2. Em "Nova ordem real", deixe a trilha em **Assistido manual (Profit Pro)**.
3. Preencha ativo, lado, entrada, stop (alvo opcional) e clique em **Revisar ticket
   manual**. O botão só habilita se todas as travas acima passarem.
4. No diálogo, copie o ticket, marque o checkbox de ciência de risco e confirme.
   O registro fica "Aguardando você enviar no Profit Pro".
5. Envie a ordem **você mesmo** no Profit Pro (com o stop cadastrado na boleta) e
   clique em **Registrar execução** com o preço real do extrato.
6. Ao encerrar no Profit Pro, clique em **Registrar saída** e informe o preço de
   saída. O app calcula o resultado bruto (sem emolumentos/IR) e alimenta os limites
   de perda diária e de perdas seguidas.

## Trilha ProfitDLL (requer ProfitDLL.dll + roteamento)

### O que é necessário (não dá para contornar)

1. **`ProfitDLL64.dll`** (ou `ProfitDLL.dll`) licenciada pela Nelogica com
   **roteamento** habilitado para a sua conta/corretora.
2. **Profit Pro aberto e logado** na sua conta, com a **senha de roteamento
   validada** na boleta (a mensagem "Senha não validada" no Profit Pro bloqueia o
   roteamento; o agente não digita senha nem testa ordem real por você).
3. Colocar a DLL em `tools\profit-rtd-bridge\bin\` (ou apontar
   `B3_PROFIT_DLL_PATH` no `bridge.env`).
4. Preencher no `bridge.env` local (nunca versionar):
   ```
   B3_REAL_TRADING=true
   B3_PROFIT_DLL_KEY=<chave de ativação>
   B3_PROFIT_USER=<usuário>
   B3_PROFIT_PASSWORD=<senha de login do Profit>
   B3_PROFIT_ROUTING_PASSWORD=<senha de roteamento da corretora>
   B3_PROFIT_ACCOUNT=<número da conta>
   B3_PROFIT_BROKER_ID=<número da corretora>
   # B3_PROFIT_DLL_PATH=C:\caminho\ProfitDLL64.dll   (opcional)
   ```
5. Conferir sem enviar ordem nenhuma:
   ```bat
   cd tools\profit-rtd-bridge
   run.cmd --real-status   & rem flag/credenciais (presente/ausente) e se a DLL existe
   run.cmd --check-real    & rem carrega a DLL e testa login/roteamento; NUNCA envia ordem
   ```
   `--real-status` e `--check-real` nunca imprimem chaves/senhas. `--once` e
   `--no-upload` não iniciam o engine de ordens.
6. Rodar `run.cmd` normalmente e abrir o painel B3. O cartão "Bridge local
   (ProfitDLL)" mostra heartbeat, `B3_REAL_TRADING`, DLL e roteamento; só com
   **"Bridge pronto"** a trilha ProfitDLL fica habilitada no formulário.
7. Preencher a ordem, revisar, marcar o checkbox e confirmar. O app grava a ordem
   como `pending_send`; o bridge reivindica (`sending`), revalida as travas no
   estado local, chama `SendOrder` e grava o `local_order_id` (`sent`). Os callbacks
   da DLL atualizam `partially_filled` / `filled` / `canceled` / `rejected` e as
   mensagens de roteamento. Cancelar uma ordem `sent` grava `cancel_pending` e o
   bridge chama `SendCancelOrderV2`.
8. Quando a ordem for executada, ela fica **Executada**; para fechar, clique em
   **Registrar saída** (o stop/posição é gerido por você no Profit Pro).

### Estados e significados

- `pending_send`: criada, aguardando o bridge (cancelável antes do envio).
- `sending`: bridge enviando; aguarde (não dá para cancelar nesse instante).
- `sent`: aceita/enviada à corretora, aguardando execução (cancelável).
- `partially_filled` / `filled`: execução parcial/total; posição sob sua gestão no
  Profit Pro; registrar saída ao encerrar.
- `cancel_pending` / `canceling`: cancelamento solicitado ao bridge.
- `canceled` / `rejected` / `expired` / `failed`: encerradas sem posição aberta
  (confira no Profit Pro quando `failed` indicar envio interrompido).
- Se o bridge ficar mais de 90 s em `sending` (interrupção no meio do envio), a
  ordem vira `failed` com aviso para conferir no Profit Pro antes de tentar de novo.

### Diagnóstico

- Log do bridge: `%LOCALAPPDATA%\profit-b3-bridge\bridge.log` (rotação em 2 MB).
- `run.cmd --real-status`: não carrega a DLL, só informa presença de arquivo/credenciais.
- `run.cmd --check-real`: carrega a DLL e, se a flag e as credenciais estiverem
  completas, tenta login/roteamento por até 10 s; retorna 0 só quando pronto.
- No app, o cartão de status mostra a mensagem vinda de `b3_bridge_status`
  (`b3_bridge_status` é singleton `id = 1`, leitura admin, escrita `service_role`).

## Banco de dados (migration `20261227130000_b3_real_orders.sql`)

- `b3_bridge_status` e `b3_real_orders` com RLS ligada. `authenticated` só lê o
  status da bridge (admin não anônimo) e as **próprias** ordens (admin). Escrita de
  ordens só pelas RPCs `SECURITY DEFINER` (admin, identidade do JWT):
  `b3_create_real_order`, `b3_cancel_real_order`, `b3_register_manual_fill`,
  `b3_close_real_order`. O bridge usa `service_role`.
- Aplicar manualmente no SQL Editor do Supabase (é aditiva/idempotente). Sem ela, a
  seção de ordens reais mostra erro amigável (reconhecendo `42P01`/`PGRST205`/404 e
  sem insistir a cada 20 s), o bridge loga uma vez e faz backoff de 5 min no
  heartbeat de `b3_bridge_status`, e o restante do painel B3 continua funcionando.
- O formulário "Nova ordem real" mostra a cotação ao vivo do contrato selecionado
  (mesma consulta `b3_quotes` dos gráficos, atualizada a cada 10 s) e o botão
  **Usar preço atual** preenche a entrada; a confirmação no Profit Pro continua
  obrigatória.

## O que não é possível / não é garantido

- Sem `ProfitDLL.dll` + licença Nelogica com roteamento + senha de roteamento
  validada + Profit Pro logado, **não há envio automático**: use o fluxo assistido manual.
- O agente não envia nem testa ordens reais; a validação ao vivo depende de você.
- Não há garantia de preço de execução (ordem a mercado/limitada pode não executar
  ou escorregar) nem de "não levar loss".
- O resultado registrado é **bruto** (sem emolumentos/IR/slippage).
- O chat do app continua **sem enviar ordens reais** (`B3_REFUSAL`): ele orienta a
  usar o painel "Ordens reais (WIN/WDO)" e nunca aceita senha/chave na conversa.
