// Web Push para avisos de sinal B3 com o app fechado.
//
// Implementa a criptografia de mensagem do RFC 8291 (aes128gcm, ECDH P-256 +
// HKDF-SHA-256 + AES-128-GCM) e a autenticação VAPID do RFC 8292 (JWT ES256),
// usando apenas WebCrypto (Deno Edge Runtime, Bun e navegador). Nada aqui envia
// ordem: o payload é só texto de aviso (título/corpo/url) para o service worker.
//
// Variáveis de ambiente esperadas nas edge functions:
//   VAPID_PUBLIC_KEY  – chave pública P-256 em base64url (65 bytes, ponto não comprimido)
//   VAPID_PRIVATE_KEY – escalar privado P-256 em base64url (32 bytes)
//   VAPID_SUBJECT     – mailto:... ou https://... (contato para o serviço de push)
// Gere o par com `npx web-push generate-vapid-keys` (nunca versione as chaves).

const encoder = new TextEncoder();

export type PushSubscriptionRecord = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

export type VapidConfig = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

export type WebPushPayload = {
  title: string;
  body: string;
  tag?: string;
  url?: string;
};

export type SenderKey = { privateKey: CryptoKey; publicKey: Uint8Array };

const MAX_PLAINTEXT_BYTES = 3000; // 3993 é o teto do RFC; folga para o delimiter 0x02

export function base64UrlToUint8Array(value: string): Uint8Array {
  const normalized = value.trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) throw new Error('base64url inválido');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function hkdfSha256(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', ikm as BufferSource, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: info as BufferSource },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

/** Gera um par ECDH P-256 efêmero para o remetente (descartado após o envio). */
export async function generateSenderKey(): Promise<SenderKey> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  ) as CryptoKeyPair;
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey);
  return { privateKey: pair.privateKey, publicKey: new Uint8Array(raw) };
}

function ecJwk(publicKeyB64Url: string, privateKeyB64Url?: string): JsonWebKey {
  const pub = base64UrlToUint8Array(publicKeyB64Url);
  if (pub.length !== 65 || pub[0] !== 0x04) throw new Error('Chave pública P-256 inválida');
  const jwk: JsonWebKey = {
    kty: 'EC',
    crv: 'P-256',
    x: uint8ArrayToBase64Url(pub.slice(1, 33)),
    y: uint8ArrayToBase64Url(pub.slice(33, 65)),
  };
  if (privateKeyB64Url) jwk.d = uint8ArrayToBase64Url(base64UrlToUint8Array(privateKeyB64Url));
  return jwk;
}

/** Importa a chave privada P-256 para ECDH (usada como remetente fixa em testes/vetores). */
export async function importEcdhPrivateKey(publicKeyB64Url: string, privateKeyB64Url: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'jwk',
    ecJwk(publicKeyB64Url, privateKeyB64Url),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits'],
  );
}

async function importEcdsaPrivateKey(publicKeyB64Url: string, privateKeyB64Url: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'jwk',
    ecJwk(publicKeyB64Url, privateKeyB64Url),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
}

export type EncryptOptions = {
  /** Par ECDH do remetente; omitido = gera um novo. Injetável para vetores de teste. */
  sender?: SenderKey;
  /** Salt de 16 bytes; omitido = aleatório. Injetável para vetores de teste. */
  salt?: Uint8Array;
  recordSize?: number;
};

/**
 * Criptografa um payload no formato `aes128gcm` de registro único (RFC 8291 §3.4
 * + RFC 8188). Retorna o corpo HTTP completo: salt(16) || rs(4) || idlen(1) ||
 * chave pública do remetente(65) || texto cifrado + tag(16).
 */
export async function encryptPushPayload(
  plaintext: Uint8Array,
  uaPublicKeyB64: string,
  authSecretB64: string,
  options: EncryptOptions = {},
): Promise<Uint8Array> {
  if (plaintext.length > MAX_PLAINTEXT_BYTES) throw new Error('Payload de push grande demais');
  const uaPublic = base64UrlToUint8Array(uaPublicKeyB64);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error('Chave pública do inscrito inválida');
  const authSecret = base64UrlToUint8Array(authSecretB64);
  if (authSecret.length !== 16) throw new Error('Segredo de autenticação do push inválido');

  const sender = options.sender ?? await generateSenderKey();
  // O import valida que o ponto está na curva P-256 (RFC 8291 §7).
  const uaKey = await crypto.subtle.importKey(
    'raw',
    uaPublic as BufferSource,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaKey },
    sender.privateKey,
    256,
  ));

  const keyInfo = concatBytes(encoder.encode('WebPush: info'), new Uint8Array([0]), uaPublic, sender.publicKey);
  const ikm = await hkdfSha256(sharedSecret, authSecret, keyInfo, 32);

  const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16));
  if (salt.length !== 16) throw new Error('Salt do push inválido');
  const cek = await hkdfSha256(ikm, salt, concatBytes(encoder.encode('Content-Encoding: aes128gcm'), new Uint8Array([0])), 16);
  const nonce = await hkdfSha256(ikm, salt, concatBytes(encoder.encode('Content-Encoding: nonce'), new Uint8Array([0])), 12);

  const record = new Uint8Array(plaintext.length + 1);
  record.set(plaintext);
  record[plaintext.length] = 0x02; // delimiter de último registro (RFC 8188)

  const aesKey = await crypto.subtle.importKey('raw', cek as BufferSource, 'AES-GCM', false, ['encrypt']);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce as BufferSource, tagLength: 128 },
    aesKey,
    record as BufferSource,
  ));

  const recordSize = options.recordSize ?? 4096;
  if (recordSize <= record.length + 16) throw new Error('recordSize insuficiente para o payload');
  const header = new Uint8Array(16 + 4 + 1 + 65);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, recordSize, false);
  header[20] = 65;
  header.set(sender.publicKey, 21);

  return concatBytes(header, ciphertext);
}

function jsonToBase64Url(value: unknown): string {
  return uint8ArrayToBase64Url(encoder.encode(JSON.stringify(value)));
}

/** Assinatura VAPID (RFC 8292): `Authorization: vapid t=<JWT ES256>, k=<chave pública>`. */
export async function createVapidAuthHeader(
  endpoint: string,
  publicKeyB64: string,
  privateKeyB64: string,
  subject: string,
  nowMs: number = Date.now(),
): Promise<string> {
  let audience: string;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:') throw new Error('endpoint precisa ser https');
    audience = url.origin;
  } catch {
    throw new Error('Endpoint de push inválido');
  }
  if (!/^(mailto:|https:\/\/)/.test(subject)) throw new Error('VAPID_SUBJECT precisa ser mailto: ou https://');
  const nowSec = Math.floor(nowMs / 1000);
  const unsigned = `${jsonToBase64Url({ typ: 'JWT', alg: 'ES256' })}.${jsonToBase64Url({
    aud: audience,
    exp: nowSec + 12 * 3600, // validade de 12h (RFC 8292 permite até 24h)
    sub: subject,
  })}`;
  const signingKey = await importEcdsaPrivateKey(publicKeyB64, privateKeyB64);
  const signature = new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    encoder.encode(unsigned) as BufferSource,
  ));
  return `vapid t=${unsigned}.${uint8ArrayToBase64Url(signature)}, k=${publicKeyB64.replace(/=+$/g, '')}`;
}

/** Lê a configuração VAPID do ambiente; retorna null se faltar alguma variável. */
export function vapidConfigFromEnv(getEnv: (name: string) => string | undefined = defaultEnv): VapidConfig | null {
  const publicKey = getEnv('VAPID_PUBLIC_KEY')?.trim();
  const privateKey = getEnv('VAPID_PRIVATE_KEY')?.trim();
  const subject = getEnv('VAPID_SUBJECT')?.trim();
  if (!publicKey || !privateKey || !subject) return null;
  return { publicKey, privateKey, subject };
}

function defaultEnv(name: string): string | undefined {
  const deno = (globalThis as { Deno?: { env?: { get?: (key: string) => string | undefined } } }).Deno;
  try {
    return deno?.env?.get?.(name);
  } catch {
    return undefined;
  }
}

export type SendWebPushOptions = {
  fetchImpl?: typeof fetch;
  nowMs?: number;
  ttlSeconds?: number;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
  timeoutMs?: number;
};

/** Envia um aviso para uma inscrição. Devolve o status HTTP do serviço de push. */
export async function sendWebPush(
  subscription: PushSubscriptionRecord,
  payload: WebPushPayload,
  vapid: VapidConfig,
  options: SendWebPushOptions = {},
): Promise<{ ok: boolean; status: number }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const body = await encryptPushPayload(
    encoder.encode(JSON.stringify(payload)),
    subscription.p256dh,
    subscription.auth,
  );
  const authorization = await createVapidAuthHeader(
    subscription.endpoint, vapid.publicKey, vapid.privateKey, vapid.subject, options.nowMs,
  );
  const res = await fetchImpl(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(options.ttlSeconds ?? 300),
      Urgency: options.urgency ?? 'high',
    },
    body: body as BodyInit,
    signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
  });
  try { await res.body?.cancel(); } catch { /* corpo descartado */ }
  return { ok: res.ok, status: res.status };
}
