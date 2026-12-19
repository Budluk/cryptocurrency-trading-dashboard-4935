# APIs das corretoras (tela Ajustes)

Tela para cadastrar as chaves de API das corretoras atendidas pelo roteador
multi-exchange (`BINANCE`, `OKX`, `BITGET`, `KUCOIN`, `GATEIO`, `BINANCE_TESTNET`
e `BYBIT_TESTNET`). Bybit continua no caminho nativo com as credenciais do
servidor; a B3 só recebe sinais e não aceita chave nesta tela.

## Como funciona

- A tela fica em **Ajustes → APIs das corretoras** (`ExchangeApiKeysPanel.tsx`).
  O formulário pede corretora, API Key, API Secret e, para OKX/Bitget/KuCoin,
  a passphrase da API. O valor digitado vai direto para a Edge Function
  `bybit-trading` (`exchange_keys_save`), nunca para `localStorage` nem para
  logs.
- `bybit-trading` exige administrador autenticado (`requireAdmin`, identidade só
  do JWT) em todas as ações `exchange_keys_*`.
- A Edge Function cifra chave, segredo e passphrase com **AES-GCM 256** (chave
  derivada do `SUPABASE_SERVICE_ROLE_KEY` via HKDF-SHA256) e grava apenas o
  ciphertext na tabela `public.exchange_credentials` (unique por usuário e
  corretora). A tabela não tem grants para `anon`/`authenticated`; só o
  `service_role` lê e grava, e somente pela Edge Function.
- `exchange_keys_list` devolve apenas corretora, dica (`••••` + 4 últimos
  caracteres da chave) e datas de criação/atualização. Chave completa, segredo
  e passphrase nunca voltam ao navegador.
- `exchange_keys_delete` remove a credencial salva; se houver credencial no
  ambiente do servidor, ela volta a valer.
- Salvar novamente a mesma corretora substitui a credencial anterior.

## Uso no roteador

- `bybit-trading` carrega a credencial salva do usuário autenticado e a injeta
  no `ExchangeContext.storedCredentials`; `exchangeGateway` usa essa credencial
  no lugar das variáveis `*_API_KEY`/`*_API_SECRET`/`*_API_PASSPHRASE`
  (`envWithStoredCredential`), mantendo as flags `*_ENABLE_LIVE` vindas do
  ambiente.
- **Leituras** (`exchange_balance`, `exchange_positions`, `exchange_ticker`,
  `exchange_instruments`) passam a usar a API real da corretora quando existe
  credencial completa salva (inclusive passphrase nas que exigem). Sem
  credencial ou com credencial incompleta, continuam simuladas.
- **Ordens reais** continuam bloqueadas por padrão: exigem a flag
  `<ID>_ENABLE_LIVE=true` no servidor, token HMAC de confirmação com os
  argumentos exatos e orçamento de risco. Testnets/paper e B3 nunca entram no
  caminho real. Nenhuma ordem real foi liberada por esta tela.

## Implantação

- Migration: `supabase/migrations/20261217120000_exchange_credentials.sql`
  (aplicada pelo SQL Editor do Dashboard).
- Edge Function: `bybit-trading` redeployada pela aba **Code** do Dashboard com
  os arquivos `bybit-trading/index.ts`, `_shared/exchangeGateway.ts` e o novo
  `_shared/exchangeKeys.ts`.
- Validação feita em 17/12/2026 no projeto publicado:
  - sonda anônima em `exchange_keys_list` → **401**;
  - admin `exchange_keys_list` → **200** `{ keys: [] }`;
  - salvar credencial de teste `BINANCE` → dica `••••1234`, sem vazar chave ou
    segredo na listagem; remover em seguida → lista vazia;
  - OKX sem passphrase, corretora não suportada (`B3`) e chave curta retornam
    mensagens em português sem gravar nada.
- Frontend publicado no Lovable em 19/12/2026 (bundle `index-D1j9sEc4.js`) e
  validado logado no app publicado: OKX mostra o campo de passphrase e bloqueia
  o envio sem ela; salvar `BINANCE` de teste exibe `••••9876` na lista e limpa os
  campos, sem chave/segredo no DOM ou em `localStorage`; remover apaga e a lista
  volta ao estado vazio. Typecheck, lint, build local e 33 testes Vitest verdes.

## Cuidados

- A cifra depende do `SUPABASE_SERVICE_ROLE_KEY` atual: se essa chave for
  rotacionada, as credenciais salvas precisam ser cadastradas de novo.
- Use chaves sem permissão de saque e, de preferência, restritas aos IPs do
  servidor.
- Testes: `src/lib/exchangeKeys.test.ts` (Vitest) e os casos de credencial salva
  em `supabase/functions/_shared/exchangeGateway.test.ts` (Bun/CI).

## Correção de leitura real (19/12/2026)

- As ações roteadas `exchange_balance`, `exchange_positions`, `exchange_ticker` e
  `exchange_instruments` chegavam aos adaptadores com o nome `exchange_*`, mas os
  adaptadores respondem por `get_balance`, `get_positions`, `get_ticker` e
  `get_instruments`. Toda leitura real de venue que nao seja Bybit falhava com "Ação
  exchange_balance não suportada por BINANCE".
- `exchangeGateway.ts` ganhou o mapa `ADAPTER_ACTIONS`/`adapterAction()`; a
  `bybit-trading` foi redeployada pela aba **Code** em 19/12/2026 e a leitura da
  Binance passou a alcançar `fapi.binance.com`.
- Com a chave real cadastrada, a Binance respondeu
  `401 {"code":-2015,"msg":"Invalid API-key, IP, or permissions for action"}`:
  conferir na Binance se a chave é HMAC, se está com **Enable Futures** e se o
  acesso por IP está irrestrito (ou com os IPs de saída do Supabase liberados).
- O painel principal (saldo/posições) continua lendo apenas a Bybit; a chave da
  Binance alimenta o roteador multi-exchange, não um card novo no dashboard.
