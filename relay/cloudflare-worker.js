// Relay TradingView -> painel (B3). Assina o alerta com HMAC-SHA256 v1 (timestamp.body).
// Configure o segredo B3_WEBHOOK_SECRET em Settings > Variables and Secrets do Worker.
const DESTINATION = "https://uohdpxkfgxmtlosnmspf.supabase.co/functions/v1/tradingview-webhook";

export default {
  async fetch(request, env) {
    if (request.method === "GET") return new Response("Relay B3 ativo.", { status: 200 });
    if (request.method !== "POST") return new Response("Método não permitido", { status: 405 });
    const secret = env.B3_WEBHOOK_SECRET;
    if (!secret) return new Response('{"error":"relay sem segredo"}', { status: 500 });
    const body = await request.text();
    const timestamp = Date.now().toString();
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${timestamp}.${body}`)));
    const signature = btoa(String.fromCharCode(...sig));
    const res = await fetch(DESTINATION, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-B3-Timestamp": timestamp, "X-B3-Signature": signature },
      body,
    });
    return new Response(await res.text(), { status: res.status, headers: { "Content-Type": "application/json" } });
  },
};
