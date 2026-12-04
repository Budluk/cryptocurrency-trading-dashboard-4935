// Relay local: B3_WEBHOOK_SECRET=... node relay/relay-b3.mjs  (porta 3001, exponha via Cloudflare Tunnel)
import http from "node:http";
import crypto from "node:crypto";

const SECRET = process.env.B3_WEBHOOK_SECRET;
if (!SECRET) { console.error("Defina B3_WEBHOOK_SECRET"); process.exit(1); }
const DESTINATION = "https://uohdpxkfgxmtlosnmspf.supabase.co/functions/v1/tradingview-webhook";

http.createServer((req, res) => {
  if (req.method !== "POST") { res.writeHead(200); return res.end("Relay B3 ativo."); }
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", async () => {
    try {
      const timestamp = Date.now().toString();
      const signature = crypto.createHmac("sha256", SECRET).update(`${timestamp}.${body}`).digest("base64");
      const r = await fetch(DESTINATION, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-B3-Timestamp": timestamp, "X-B3-Signature": signature },
        body,
      });
      res.writeHead(r.status, { "Content-Type": "application/json" });
      res.end(await r.text());
    } catch {
      res.writeHead(502); res.end('{"error":"falha ao repassar"}');
    }
  });
}).listen(3001, () => console.log("Relay B3 na porta 3001"));
