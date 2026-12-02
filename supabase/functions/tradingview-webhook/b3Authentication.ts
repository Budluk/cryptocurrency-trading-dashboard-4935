/** HMAC B3 v1 signs timestamp + raw body. No secret or body is ever logged. */
export async function verifyB3Signature(body: string, signature: string | null, timestamp: string | null, secret: string, now = Date.now()): Promise<boolean> {
  if (!timestamp || !/^\d{13}$/.test(timestamp) || !signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) return false;
  if (Math.abs(now - Number(timestamp)) > 120_000) return false;
  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    return await crypto.subtle.verify('HMAC', key, Uint8Array.from(atob(signature), c => c.charCodeAt(0)), encoder.encode(`${timestamp}.${body}`));
  } catch { return false; }
}

/** Stable UUID for one alert: database primary key rejects retries across instances. */
export async function b3EventId(body: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)));
  hash[6] = (hash[6] & 15) | 80;
  hash[8] = (hash[8] & 63) | 128;
  const h = Array.from(hash.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
