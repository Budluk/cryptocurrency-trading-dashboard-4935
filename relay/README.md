# Relay de alertas TradingView (B3)

O TradingView não assina alertas. Este relay recebe o alerta, assina com `B3_WEBHOOK_SECRET`
(HMAC-SHA256 de `timestamp.body`, base64) e repassa para `tradingview-webhook`.
O mesmo segredo precisa estar salvo nos segredos do backend. Nunca coloque o segredo na mensagem do alerta.

- Cloudflare Worker: cole `cloudflare-worker.js`, adicione o segredo e use a URL HTTPS do Worker no TradingView. O app Lovable continua hospedado no Lovable; este Worker é apenas o intermediário.
- Local: `B3_WEBHOOK_SECRET=... node relay/relay-b3.mjs` + Cloudflare Tunnel apontando para a porta 3001.

## Proteção e confirmação de entrega

O Worker aceita POST apenas dos quatro IPs oficiais do TradingView, usando `CF-Connecting-IP` definido pela Cloudflare, e valida JSON B3 antes de assinar. Não aceita campos extras como chaves ou senhas. Limite de 8 KiB, sem logs do corpo ou do segredo, sem devolver erros internos do painel. A vigência, confiança mínima e horário continuam validados pelo painel.

Confira os IPs na [documentação oficial do TradingView](https://www.tradingview.com/support/solutions/43000529348-how-to-configure-webhook-alerts/) se o serviço mudar suas origens. A lista identifica o serviço, não sua conta TradingView: não compartilhe a URL, que pode ser chamada por outras contas desse serviço. O painel permanece somente de sinais B3, sem ordens em corretora.

O TradingView cancela a entrega após 3 segundos. O Worker limita a chamada ao painel a 2,5 segundos e devolve erro se não conseguir confirmar a resposta. Um timeout não prova que o painel deixou de gravar: confira o histórico antes de reenviar. Não há fila durável nem garantia de entrega neste script; confira também a coluna **Webhook status** no histórico do alerta do TradingView.

Não publique a versão Node local como endpoint público sem proteção de origem: ela ainda não verifica a origem TradingView. Para exposição pública use o Worker protegido; o script local permanece apenas para desenvolvimento em ambiente controlado.

## Validação real pendente

1. Autorizar a conta Cloudflare e confirmar a criação do intermediário (verificar plano e custos antes da publicação).
2. Salvar o mesmo `B3_WEBHOOK_SECRET` no Worker e no Supabase conectado, usando os respectivos cofres, nunca no código ou no alerta.
3. Criar alerta de condição M1 confirmado em M5, com o contrato vigente, JSON numérico e confiança de pelo menos 80%, durante o pregão.
4. Conferir entrega no TradingView, o sinal no painel e a rejeição de requisições sem origem/assinatura válida.

Guia passo a passo (JSON do alerta, horario, contrato vigente e erros comuns): docs/tradingview-b3-alert.md.
