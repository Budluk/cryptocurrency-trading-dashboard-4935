# Relay de alertas TradingView (B3)

O TradingView não assina alertas. Este relay recebe o alerta, assina com `B3_WEBHOOK_SECRET`
(HMAC-SHA256 de `timestamp.body`, base64) e repassa para `tradingview-webhook`.
O mesmo segredo precisa estar salvo nos segredos do backend. Nunca coloque o segredo na mensagem do alerta.

- Cloudflare Worker: cole `cloudflare-worker.js`, adicione o segredo e use a URL do Worker no TradingView.
- Local: `B3_WEBHOOK_SECRET=... node relay/relay-b3.mjs` + Cloudflare Tunnel apontando para a porta 3001.
