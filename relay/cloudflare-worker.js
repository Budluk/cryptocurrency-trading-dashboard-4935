// Relay TradingView -> painel (B3). Assina o alerta com HMAC-SHA256 v1 (timestamp.body).
// Configure o segredo B3_WEBHOOK_SECRET em Settings > Variables and Secrets do Worker.
const DESTINATION = "https://uohdpxkfgxmtlosnmspf.supabase.co/functions/v1/tradingview-webhook";
// Official TradingView webhook sources. CF-Connecting-IP is set by Cloudflare.
// Never replace this check with a body password or caller-controlled forwarded IP.
const TRADINGVIEW_IPS = new Set(["52.89.214.238", "34.212.75.30", "54.218.53.128", "52.32.178.7"]);
const MAX_BODY_BYTES = 8192;
const reply = (status, error) => Response.json({ error }, { status });

async function readAlert(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function validAlert(body) {
  try {
    const alert = JSON.parse(body);
    const fields = new Set(['market', 'exchange', 'symbol', 'action', 'price', 'confidence', 'qty', 'atr', 'rsi', 'stop_loss', 'take_profit', 'leverage']);
    return alert && typeof alert === 'object' && !Array.isArray(alert)
      && Object.keys(alert).every(key => fields.has(key))
      && alert.market === 'B3' && (alert.exchange === undefined || alert.exchange === 'B3')
      && typeof alert.symbol === 'string' && /^(WIN|WDO)[FGHJKMNQUVXZ]\d{2}$/.test(alert.symbol)
      && typeof alert.action === 'string' && /^(buy|sell|compra|venda)$/i.test(alert.action)
      && typeof alert.price === 'number' && Number.isFinite(alert.price) && alert.price > 0
      && typeof alert.confidence === 'number' && Number.isFinite(alert.confidence) && alert.confidence >= 0 && alert.confidence <= 100
      && ['qty', 'atr', 'rsi', 'stop_loss', 'take_profit', 'leverage'].every(key => alert[key] === undefined || (typeof alert[key] === 'number' && Number.isFinite(alert[key])));
  } catch { return false; }
}

export default {
  async fetch(request, env) {
    if (request.method === "GET") return new Response("Relay B3 ativo.", { status: 200 });
    if (request.method !== "POST") return new Response("Método não permitido", { status: 405 });
    if (!TRADINGVIEW_IPS.has(request.headers.get('CF-Connecting-IP'))) return reply(403, 'Origem não autorizada');
    const secret = env.B3_WEBHOOK_SECRET;
    if (!secret) return reply(503, 'Intermediário não configurado');
    if (!(request.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/json')) return reply(415, 'Use JSON');
    let body;
    try { body = await readAlert(request); } catch { return reply(400, 'Alerta inválido'); }
    if (body === null) return reply(413, 'Alerta muito grande ou vazio');
    if (!validAlert(body)) return reply(400, 'Alerta B3 inválido');
    const timestamp = Date.now().toString();
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${timestamp}.${body}`)));
    const signature = btoa(String.fromCharCode(...sig));
    try {
    const res = await fetch(DESTINATION, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-B3-Timestamp": timestamp, "X-B3-Signature": signature },
      body,
      signal: AbortSignal.timeout(2500),
    });
    await res.body?.cancel();
    // Never return upstream errors, URLs, bodies or credentials.
    return res.ok ? Response.json({ received: true }, { status: 200 }) : reply(502, 'Painel não confirmou o alerta');
    } catch { return reply(502, 'Entrega não confirmada'); }
  },
};
