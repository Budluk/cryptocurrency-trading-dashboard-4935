# Alerta do TradingView para o painel B3

Passo a passo para levar um sinal real do TradingView ao painel. O painel e **somente sinais**:
o alerta nao abre ordem, nao chama a corretora e so habilita o botao **Simular entrada** depois
que o sinal e gravado em `b3_signals`.

## 1. URL do webhook

Use sempre a URL do Worker (nunca a funcao do Supabase direto):

```
https://b3-tradingview-relay.lucasbudniak0013.workers.dev/
```

O Worker so aceita POST dos IPs oficiais do TradingView e assina o alerta com
`B3_WEBHOOK_SECRET`. O segredo fica no cofre do Worker e do Supabase; **nunca** va na
mensagem do alerta.

## 2. Mensagem do alerta (JSON)

No TradingView: **Create alert** -> Condition -> escolha o contrato -> **Notifications** ->
marque **Webhook URL** e cole a URL acima -> em **Message** cole o JSON:

```json
{
  "market": "B3",
  "exchange": "B3",
  "symbol": "WING27",
  "action": "buy",
  "price": {{close}},
  "confidence": 85,
  "stop_loss": 129400,
  "take_profit": 131200
}
```

Regras que precisam bater:

| Campo | Regra |
| --- | --- |
| `market` | exatamente `"B3"` |
| `exchange` | opcional; se vier, tem que ser `"B3"` |
| `symbol` | literal no formato `WING27` / `WDOF27` (WIN ou WDO + mes + 2 digitos). O WIN so vence em meses pares (letras G, J, M, Q, V, Z); `WINF27` nao existe e e rejeitado. `{{ticker}}` pode virar `WINZ2026` e sera rejeitado |
| `action` | `buy`/`sell` (ou `compra`/`venda`) |
| `price` | numero > 0 (ex.: `{{close}}`) |
| `confidence` | numero de 0 a 100; o painel grava somente **>= 80** |
| `stop_loss` / `take_profit` | opcionais, numeros; se faltarem, o painel calcula o stop padrao |

Nada de campos extras (chave, senha, texto livre): o Worker rejeita o alerta inteiro.

## 3. Horario e contrato

- O sinal so e gravado em dia de pregao, de **09:00 a 17:50 BRT**. Nao ha pregao em
  feriados nacionais, Carnaval, Sexta-feira Santa, Corpus Christi, 24 e 31/12; na
  Quarta-feira de Cinzas o pregao comeca as **13:00 BRT**.
- Use o contrato vigente (o painel B3 mostra o simbolo ativo):
  - **WIN**: `WINZ26` ate 16/12/2026, `WING27` de 17/12/2026 a 17/02/2027, `WINJ27`
    de 18/02/2027 a 14/04/2027 (depois `WINM27`, `WINQ27`, `WINV27`, `WINZ27`...).
    O WIN vence na quarta-feira mais proxima do dia 15 dos meses pares; `WINF27`
    nunca existiu.
  - **WDO**: `WDOF27` ate 04/01/2027, `WDOG27` de 05/01/2027 a 01/02/2027, `WDOH27`
    de 02/02/2027 a 01/03/2027 (depois `WDOJ27`, `WDOK27`...). O WDO vence no
    primeiro dia util de cada mes.
- Fora do pregao o Worker ainda responde `200 {"received":true}`, mas o painel descarta o
  sinal (`ignored`) e nada e gravado.
- Cada alerta valido tambem grava o preco em `b3_ticks`; uma simulacao paper aberta
  usa esses ticks (posteriores a abertura) para saida automatica quando o stop ou o
  alvo e tocado. E o preco do alerta, nao cotacao ao vivo.

## 4. Como conferir

1. No TradingView, abra o alerta e veja a coluna **Webhook status**.
2. No painel B3, o cartao do contrato mostra o sinal pre-entrada e o **Simular entrada** fica
   habilitado (dentro da janela de validade).
3. No Supabase, `b3_signals` deve ganhar uma linha com `executed = false`.

## 5. Erros comuns

| Resposta | Causa provavel |
| --- | --- |
| 403 `Origem nao autorizada` | chamada nao veio dos IPs do TradingView (teste local/Postman) |
| 503 `Intermediario nao configurado` | `B3_WEBHOOK_SECRET` ausente no Worker |
| 415 `Use JSON` | alerta sem `Content-Type: application/json` |
| 400 `Alerta B3 invalido` | campo extra, simbolo fora do padrao, preco/confianca invalidos |
| 413 `Alerta muito grande ou vazio` | mensagem acima de 8 KiB |
| 502 `Painel nao confirmou o alerta` | Worker assinou mas o Supabase recusou (segredo diferente) ou demorou mais de 2,5 s |

Ao trocar o segredo, atualize os tres cofres: Worker, Supabase e GitHub Actions
(`Daily Smoke`). O smoke #21 de 12/12/2026 confirmou a sincronizacao.

## 6. Seguranca

- Nao coloque o segredo no alerta, em prints, issues ou chat.
- A URL do Worker identifica o servico do TradingView, nao a sua conta: nao publique.
- O painel continua em demo/paper; nenhuma ordem real e enviada.
