# Bridge Profit Pro (RTD) -> Supabase (WIN / WDO)

Processo local para Windows que lê as cotações de WIN e WDO no **Profit Pro**
via RTD/DDE e grava no Supabase:

- `b3_quotes`: última cotação por contrato (preço, abertura, máxima, mínima,
  fechamento anterior, variação %, negócios, horário do último negócio).
- `b3_candles_1m`: candles de 1 minuto (OHLC + negócios acumulados) agregados
  pelo próprio bridge.

O painel B3 lê essas tabelas para mostrar cotação e gráfico de candles reais.
Por padrão **o bridge não envia ordens, não acessa sua conta e não lê nenhuma
credencial da corretora** — ele apenas lê dados públicos de mercado que o Profit
Pro já exibe e que você autorizou a exportar por RTD.

> **Ordens reais (opcional, desligado por padrão):** a partir de 27/12/2026 o
> bridge também pode enviar/cancelar a ordem de entrada criada e confirmada no
> painel B3 **somente** se `B3_REAL_TRADING=true` no `bridge.env` e houver
> `ProfitDLL64.dll` licenciada pela Nelogica com roteamento, login e corretora
> conectados. Sem a flag, ele apenas grava `real_trading_enabled=false` em
> `b3_bridge_status` e segue somente leitura. Detalhes completos, riscos e
> travas: `docs/b3-real-orders.md`. O chat do app nunca envia ordem real.

## Pré-requisitos

1. Windows com .NET Framework 4.x (`csc.exe`, já vem no Windows).
2. Profit Pro aberto e logado na sua conta.
3. Exportação RTD ativa no Profit Pro:
   - `Configurações` -> `RTD` -> marcar **"Ativar transferência de dados"**.
   - `Exportar em Tempo Real (RTD/DDE)` (menu `Cotações` ou similar): escolher
     RTD, incluir os contratos vigentes (ex.: `WING27`, `WDOF27`) e clicar em
     **OK**.
   - Os códigos RTD usados são `<CONTRATO>_F_0` (ex.: `WING27_F_0`). O bridge
     descobre o contrato vigente em `public.b3_contracts`; se preferir, force
     com `B3_SYMBOLS=WING27,WDOF27` no `bridge.env`.
4. Chave `service_role` do Supabase (Dashboard -> Project Settings -> API Keys;
   em "Legacy API keys" -> `service_role` -> Reveal, ou uma secret key com
   permissão de service role).

## Configuração local (nunca versionar)

Copie `bridge.env.example` para
`%USERPROFILE%\.config\profit-b3-bridge\bridge.env` e preencha:

```
SUPABASE_URL=https://uohdpxkfgxmtlosnmspf.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<sua_chave_service_role>
B3_POLL_MS=1500
```

Regras de segurança:

- A chave `service_role` **nunca** deve ir para o repositório, para o `.env` do
  app, para o navegador ou para o chat.
- Sem `B3_REAL_TRADING=true`, o bridge grava somente em `b3_quotes`,
  `b3_candles_1m` e no heartbeat `b3_bridge_status` (sem segredos); a leitura no
  app é restrita a administradores autenticados (RLS).
- Com `B3_REAL_TRADING=true`, o bridge também lê a fila `b3_real_orders` e grava
  status/`local_order_id`; chave, usuário, senha de login e senha de roteamento
  ficam **apenas** neste `bridge.env` local e nunca são logados nem enviados ao
  banco. Senha de roteamento ≠ senha de login.
- Variáveis de ambiente `SUPABASE_*` e `B3_*` também são aceitas e têm
  precedência sobre o arquivo.

## Compilar e rodar

```bat
cd tools\profit-rtd-bridge
build.cmd
run.cmd
```

Opções úteis:

| Comando | O que faz |
| --- | --- |
| `run.cmd --once --no-upload --print` | Só lê o RTD e imprime; não grava nada (teste rápido). |
| `run.cmd --once` | Lê o snapshot e grava cotação (e candle se o pregão estiver aberto). |
| `run.cmd` | Fica rodando: lê a cada `B3_POLL_MS`, grava mudanças e heartbeat. |
| `run.cmd --print` | Imprime cada leitura no console (diagnóstico). |
| `run.cmd --force-candles` | **Só para teste fora do pregão**; gera candles artificiais. |
| `run.cmd --no-candles` | Não grava candles (somente cotações). |
| `run.cmd --test-alert` | Envia um alerta de teste ao Telegram/webhook configurado e encerra (não lê o RTD). |
| `run.cmd --real-status` | Mostra se `B3_REAL_TRADING` está ligado, quais credenciais ProfitDLL estão presentes (sem exibir valores) e se a DLL existe; não conecta nem envia. |
| `run.cmd --check-real` | Carrega a ProfitDLL e, com a flag e as credenciais completas, testa login/roteamento por até 10 s; **nunca envia ordem**. |
| `run.cmd --once` | Snapshot de leitura; **não** inicia o engine de ordens reais. |

Comportamento:

- **Cotação**: grava quando algum campo muda e, no máximo a cada 30 s, regrava
  para servir de heartbeat (`updated_at`); o app mostra "bridge ativo" quando a
  última gravação tem até 90 s.
- **Candles**: somente durante o pregão (seg–sex, 09:00–18:35 BRT, respeitando
  feriados e abertura tardia). Cada minuto vira um candle com a primeira e a
  última leitura, máxima/mínima e o acumulado de negócios (`NEG`) do RTD. O app
  calcula a atividade do candle pela diferença do acumulado.
- **Reconexão**: se o `RefreshData` ficar sem entregar tópicos, o bridge
  reconecta a cada 5 minutos para obter um snapshot novo via `ConnectData`.
  Com o mercado fechado, o RTD só devolve o snapshot da conexão; por isso os
  candles só aparecem depois que o bridge roda com o pregão aberto.
- **Alertas externos (opcional)**: durante o pregão, se nenhuma cotação válida
  chegar por `B3_STALE_ALERT_MINUTES` (padrão 2 min), o bridge envia um alerta
  ao Telegram e/ou webhook configurado; quando as cotações voltam (ou o pregão
  fecha), envia o aviso de recuperação. Alertas repetidos do mesmo tipo
  respeitam `B3_ALERT_COOLDOWN_MINUTES` (padrão 15 min). Sem essas variáveis,
  o bridge apenas registra no log e o painel mostra o aviso de bridge atrasado.
- Logs em `%LOCALAPPDATA%\profit-b3-bridge\bridge.log` (rotação em 2 MB).

Para deixar rodando ao ligar o Windows, copie/atalhe `start-hidden.vbs` para
`shell:startup` (ele abre `bin\bridge.exe` oculto, só se ainda não estiver rodando,
e o bridge tenta conectar ao RTD a cada 5 s até o Profit Pro abrir); alternativamente
use uma tarefa no Task Scheduler com "Executar somente quando o usuário estiver
conectado". Rode `build.cmd` antes. O Profit Pro também precisa estar aberto e com o
RTD ativo.

Se a migration `20261227130000_b3_real_orders.sql` ainda não foi aplicada, o bridge
loga **uma vez** que `b3_bridge_status` está indisponível e repete o heartbeat de
ordens reais só a cada 5 min (sem spam no log); cotações e candles continuam sendo
gravados normalmente e o app mostra o aviso amigável na seção "Ordens reais".

## Alertas quando o bridge cai (opcional)

Acrescente ao `bridge.env` (nunca versione esses valores):

```
# Telegram (bot criado no @BotFather; chat_id da conversa ou grupo)
B3_ALERT_TELEGRAM_BOT_TOKEN=<token_do_bot>
B3_ALERT_TELEGRAM_CHAT_ID=<chat_id>
# e/ou webhook genérico, que recebe POST JSON {source, event, text, sent_at}
B3_ALERT_WEBHOOK_URL=https://exemplo.com/webhook-b3
B3_STALE_ALERT_MINUTES=2
B3_ALERT_COOLDOWN_MINUTES=15
```

Teste sem esperar uma queda: `run.cmd --test-alert`. O painel B3 também avisa
(e oferece "Testar reconexão") quando `b3_quotes` fica mais de 2 min sem
heartbeat; o alerta do bridge cobre o caso em que o app está fechado. Os
alertas são apenas texto de monitoramento: nada é enviado à corretora.

## Verificar se está gravando

```powershell
# com a chave service_role em $env:SUPABASE_SERVICE_ROLE_KEY
$h = @{ apikey = $env:SUPABASE_SERVICE_ROLE_KEY; Authorization = "Bearer $($env:SUPABASE_SERVICE_ROLE_KEY)" }
(Invoke-WebRequest "https://uohdpxkfgxmtlosnmspf.supabase.co/rest/v1/b3_quotes?select=*" -Headers $h).Content
(Invoke-WebRequest "https://uohdpxkfgxmtlosnmspf.supabase.co/rest/v1/b3_candles_1m?select=*&order=bucket_start.desc&limit=5" -Headers $h).Content
```

Ou abra o painel B3 no app autenticado como administrador: o cartão do ativo
mostra a cotação, o horário do último negócio, a idade da gravação do bridge e
o gráfico de candles (com opção de voltar ao TradingView).

## Problemas comuns

- `ServerStart retornou 0`: o RTD não está ativo no Profit Pro ou o Profit não
  está aberto. Refaça a exportação RTD e deixe o diálogo fechado/OK.
- `ULT` vazio ou ativo sem preço: o contrato não está na lista exportada no
  Profit Pro. Inclua o contrato vigente (código `_F_0`) na exportação.
- `401/403` no upload: chave `service_role` errada/expirada ou RLS sem a
  política de `service_role`.
- `404` nas tabelas: aplique a migration
  `supabase/migrations/20261221233000_b3_profit_rtd_market_data.sql`.
- Nada aparece no gráfico com o mercado fechado: esperado; o histórico começa
  a ser formado no próximo pregão com o bridge rodando.

## Ordens reais (opcional, desligado por padrão)

O engine de ordens reais (`ProfitDll.cs`) fica **inativo** até você definir
`B3_REAL_TRADING=true` e as credenciais no `bridge.env` (veja
`bridge.env.example` e `docs/b3-real-orders.md`). Ele:

- grava o heartbeat em `b3_bridge_status` (sem segredos) mesmo desligado;
- com a flag ligada, carrega `ProfitDLL64.dll`/`ProfitDLL.dll` (de `bin\`, do
  `PATH` ou de `B3_PROFIT_DLL_PATH`), faz login/roteamento e reivindica ordens
  `pending_send` criadas e confirmadas no painel B3 do app;
- revalida no bridge as travas (1 contrato, contrato do ativo, stop ≤ 0,5%,
  risco ≤ 0,5% do capital, pregão aberto, `confirmed_by_user`) antes de chamar
  `SendOrder`; envia cancelamentos via `SendCancelOrderV2`;
- **não** envia stop automático nem zeragem de posição: após executada, a
  posição é gerida manualmente no Profit Pro;
- não inicia em `--once`, `--no-upload`, `--real-status` ou `--check-real`.

Se a DLL não existir ou não tiver licença/roteamento ativo, o bridge continua
lendo RTD normalmente e informa o motivo em `b3_bridge_status`; o fluxo
assistido manual (app monta o ticket, você envia no Profit Pro e registra no
app) funciona sem a DLL.

## Limitações (importante)

- Por padrão o bridge é **somente leitura de mercado**. O envio automático exige
  ProfitDLL licenciada pela Nelogica com roteamento, Profit Pro logado e senha
  de roteamento validada; sem isso, opere pelo fluxo assistido manual. O app e o
  chat nunca enviam ordens reais por conta própria, e não há garantia de lucro
  nem de "não levar loss": teste antes no simulador do Profit Pro.
- O RTD do Profit Pro pode ter pequenos atrasos/limites; os candles refletem as
  leituras do bridge, não o tick a tick da B3.
- Este bridge não substitui os alertas do TradingView: `b3_ticks` continua
  sendo o preço dos alertas recebidos, não a cotação RTD.
