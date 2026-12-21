# Modo demo operacional (paper trading)

O modo demo permite testar o **ciclo operacional completo do robô** sem dinheiro
real: sinal → decisão → ordem simulada → posição → stop/take profit → PnL → log.

## Como usar

1. Aba **Robô** → o **Modo Demo (paper)** já vem ligado. Se estiver
   desligado, ligue a chave (pare o robô antes, se ele estiver rodando).
2. O saldo virtual começa em **$20** (ou usa o saldo já existente da conta demo).
3. Clique em **Iniciar robô** para o loop de 60 s, ou em **Rodar 1 ciclo** para
   disparar um ciclo imediato enquanto testa.
4. Acompanhe **Saldo virtual**, **PnL não realizado**, **PnL total**, o
   **Gráfico de operações em andamento** (séries Demo e Real) e a aba
   **Conta Demo** (até 10 posições).
5. **Reset** ao lado do switch restaura $20 e fecha as posições paper.

O demo é o **padrão**: sem escolha gravada, o robô abre em demo. A escolha fica
salva no `localStorage` (`trading-demo-mode`); desligar a chave grava `false` e
passa para a conta real. Depois de recarregar a página, o robô mantém o modo
escolhido — nunca cai em "conta real" por acidente.

## O que é simulado

| Etapa | Comportamento no demo |
|---|---|
| Sinal | `planDemoTrade`: direção pela variação 24 h do ticker, stop 0,4 %, take profit 1 % e alavancagem 5x — sem IA paga, horário bloqueado ou filtros históricos |
| Preço | API pública de tickers da Bybit (sem chave, sem assinatura) |
| Abertura | `openDemoPosition`: margem = preço × quantidade ÷ alavancagem, debitada do saldo |
| Posição | `demo_positions` com `status='open'`, stop, take profit e alavancagem local |
| Saída | `updateDemoPositions` a cada 10 s cruza SL/TP; stop tem precedência. Após 0,5 % a favor, o stop é tracionado para 0,2 % do preço e nunca é afrouxado |
| Fechamento | `demo_positions` marcada como `closed` com `close_reason` e `closed_at` |
| Resultado | margem devolvida na conta, PnL creditado pelo trigger de `demo_trades`; trade gravado em `demo_trades`. O PnL absoluto é `(saída − entrada) × quantidade` — a alavancagem define a margem, não multiplica o lucro |
| Persistência | abertura/fechamento serializados; a linha usa o mesmo `id` da posição da UI, o update exige ao menos uma linha afetada, o stop trailing é gravado antes de ser usado e a UI só muda depois que conta e posição são gravadas |
| Auditoria | log no console com `mode=DEMO`; nenhuma escrita em `agent_*` |
| Gráfico | barras de PnL aberto por ativo, comparando Demo (paper) e Real, sem nova chamada à exchange |

As tabelas `demo_accounts`, `demo_positions` e `demo_trades` já existiam. A
migration `20261128140000_demo_ledger_versioning.sql` agora versiona o `CREATE
TABLE IF NOT EXISTS`, a RLS por usuário de `demo_trades` e o trigger de crédito
de PnL — ele só é criado se não houver outro trigger de usuário na tabela, para
não duplicar o crédito em produção.

## Isolamento de ordens reais

Com o demo ligado, o robô **não chama**:

- `place_order` (abertura, pyramiding, ordens armadas ou painel do robô);
- `set_trading_stop` e as saídas inteligentes (`updateSmartExits`);
- `get_positions`/`get_balance` da conta real na inicialização;
- sincronização de PnL de posições reais (`syncClosedPositionsPnL`);
- limpeza de posições órfãs (`cleanupOrphanPositions`).

Ordens armadas S/R ficam desativadas no demo. Os painéis manuais de corretora
(fora do robô) continuam com seu comportamento normal e não devem ser usados
para testar o demo.

## Validação

- `src/lib/demoTrading.test.ts`: plano determinístico do ciclo, margem, PnL sem
  dupla alavancagem, trailing stop, precedência do stop e persistência.
- `src/lib/tradePnl.test.ts`: convenção única de PnL absoluto e percentual.
- `src/lib/openPositionsChart.test.ts`: agrupamento das posições abertas por
  ativo, separando as séries Demo/Real e ignorando PnL inválido.
- `src/lib/activeTrade.test.ts`: qual abertura vira o card do chat (executada ou
  simulada), fechamento por símbolo, último stop ajustado e entrada estimada.
- `src/components/TradeLiveChart.test.tsx`: selos de limite aprovado/reprovado,
  entrada estimada e simulação que nunca chama `get_positions`.
- `e2e/dashboard.spec.ts`: liga o demo, roda um ciclo, confirma a posição paper,
  fecha a posição, recarrega, lê o `demo_positions` do banco e afirma que nenhuma
  posição aberta retornou e que **nenhum** `place_order`, `set_trading_stop`,
  `get_positions` ou `get_balance` foi enviado depois do demo.
- `dry_run` do chat continua separado: ele não grava nada e não abre ordens.

## Gráfico da operação no chat

- Depois de uma abertura confirmada (`execute_order` executado), o chat mostra um
  card "Operação ao vivo" com velas da Bybit, atualizadas a cada 15 segundos. O
  card é somente leitura: não envia ordens nem altera stops.
- No modo `dry_run`, a mesma abertura simulada também ganha um card
  "Simulação ao vivo", com o rótulo de simulação e sem consultar posições reais.
- As linhas mostram entrada, stop, alvo e preço atual; o cabeçalho traz lado,
  estado da posição e R:R. O card também exibe regime (EMA 8/21), RVOL e ATR
  calculados das próprias velas, além do volume em cada candle.
- A cada atualização o card consulta `get_positions` somente leitura: quando a
  posição existe, usa `avgPrice`, `markPrice`, `size` e `leverage` reais da
  Bybit. Se não houver posição confirmada nem entrada no payload, a entrada é
  sinalizada como estimada e o PnL fica oculto para não sugerir precisão falsa.
- O seletor permite alternar entre velas de 1, 5 e 15 minutos; passar o cursor
  sobre o gráfico mostra OHLCV da vela. Há ainda distância até stop/alvo, risco
  em USDT e um botão para copiar a ficha exata da operação.
- O card confere stop, alavancagem e R:R contra os limites do robô (0,25%–0,50%,
  3x–6x e R:R mínimo 1,7) e mostra um selo verde/vermelho por item. Quando a
  entrada é estimada, a conferência de stop/R:R fica oculta em vez de inventar
  precisão; a ficha copiada inclui o mesmo resumo de limites.
- O card desaparece quando o chat registra um `execute_close` executado para o
  mesmo símbolo ou quando `get_positions` confirma que a posição foi encerrada
  na exchange.
- O card simulado depende de a `bybit-trading` devolver `tool`/`args` em
  `simulated`. O CI não publica Edge Functions: qualquer mudança nessa função
  precisa de deploy manual pela aba **Code** do Supabase (ou `supabase functions
  deploy`), conferindo que o conteúdo publicado bate com o commit.

## Diagnóstico da IA no chat

- O botão **Testar conexão da IA** chama `ai-market-analysis` com a ação
  `research_ai_diagnostic` e mostra apenas provedor, se houve fallback,
  horário, duração e o resultado de cada tentativa.
- A resposta nunca traz chaves, URLs, modelos de outros provedores nem o corpo
  da resposta do modelo; o gateway gerenciado é pulado para o teste refletir
  apenas os provedores diretos.
- Pode ser usado por qualquer sessão autenticada (o botão fica no chat). A aba
  **Pesquisa** continua restrita a administradores.
- O teste usa 64 tokens porque modelos de raciocínio podem gastar os primeiros
  tokens antes de devolver conteúdo.

## Simulação B3 antes da operação

- Cada cartão de pré-entrada (mini índice e mini dólar) mostra o sinal e o botão
  **Simular entrada**, habilitado apenas com pregão aberto, contrato vigente,
  sinal com menos de 5 minutos e confiança de 80% ou mais.
- O diálogo de confirmação exibe entrada, contratos, stop e alvo em pontos e
  reais, risco, R:R e horário do sinal. Os contratos saem do risco de 0,5% do
  capital informado (teto de 20), com aviso quando o stop passa de 0,5% do
  preço. Nada é registrado antes de **Confirmar simulação**.
- A simulação é salva na conta do administrador em `b3_paper_trades` (com
  cópia local em `localStorage`, até 20 registros, como espelho/reserva),
  não envia ordem à corretora nem altera o saldo demo em USDT. Confirmar
  chama a função `b3_claim_signal`, que marca o sinal como `executed = true`
  de forma atômica: um mesmo sinal só origina uma simulação (o segundo clique
  recebe "sinal já utilizado"). A linha guarda o `signal_id` do sinal do
  TradingView. O acesso direto à tabela exige administrador autenticado e a
  identidade vem só do token (`auth.uid()`); `anon` não tem acesso.
  **Encerrar com resultado** pede o preço de saída e grava pontos, R$, R:R
  realizado e se bateu alvo, stop ou saída manual; o painel resume as
  simulações encerradas (acertos, taxa, líquido, média e R:R médio). O
  resultado é teórico, sem corretagem, slippage ou IR. **Descartar** remove o
  registro aberto sem resultado. Se o servidor não responder, a simulação
  fica só neste navegador (`savedToAccount` ausente), com aviso no painel;
  continua visível, mas não é sincronizada.
- Sinal novo e utilizável dispara um toast e um bipe curto opcional (pode ser
  silenciado no cabeçalho do painel). O botão de notificações do navegador (sino)
  só fica ativo depois de a permissão ser concedida; ao clicar ele pede permissão e
  mostra uma notificação quando um sinal novo e utilizável chega
  com a aba em segundo plano. Com o app fechado não há envio: isso exigiria Web
  Push com VAPID/servidor ou SMTP próprio. Contratos a até 3 dias do vencimento
  mostram aviso no cartão.
- Limites do paper B3 (espelham as regras de risco do robô, todos só simulação):
  perda diária de 2% do capital informado bloqueia novas simulações até o dia
  seguinte (BRT); até 20 trades/dia; até 5 posições abertas; 1 simulação aberta por
  ativo; pausa de 3h após 3 perdas seguidas (kill switch); ativo em blacklist no
  dia após 3 stops seguidos ou taxa de acerto abaixo de 35% (mínimo 5 fechadas); e
  janela de baixa liquidez bloqueada (horas UTC 0, 13 e 21 — 10h–10h59 BRT dentro
  do pregão). O motivo do bloqueio aparece no cartão e o painel mostra o resumo do
  dia (resultado, trades, posições).
- Saída automática paper: a cada 15 s o painel lê `b3_ticks` (preços de alertas
  válidos do TradingView) dos contratos com simulação aberta. O primeiro tick
  posterior à abertura que tocar o stop ou o alvo encerra a simulação naquele nível
  (stop tem prioridade; o preço de saída é o nível definido no sinal, não o preço do
  tick) e grava o resultado na conta (`closeB3PaperTrade`) ou só no espelho local se
  o registro não estiver sincronizado. É preço de alerta, não cotação ao vivo nem
  execução real; alertas esparsos podem não tocar o nível.
- Pregão e agenda B3: sem pregão em feriados nacionais, Carnaval, Sexta-feira
  Santa, Corpus Christi e 24/31/12; Quarta-feira de Cinzas abre às 13:00 BRT. O WIN
  vence na quarta mais próxima do dia 15 dos meses pares (`WING27` de 17/12/2026 a
  17/02/2027; `WINF27` não existe) e o WDO no primeiro dia útil de cada mês
  (`WDOF27` até 04/01/2027; `WDOG27` em 05/01/2027). A agenda é gerada de 2026 a
  2029 em `src/lib/b3Contracts.ts` e espelhada no backend e em `b3_contracts`.
- Sinal antigo, de contrato anterior, fora do pregão ou com atualização
  indisponível mantém o botão desabilitado com o motivo exibido.
