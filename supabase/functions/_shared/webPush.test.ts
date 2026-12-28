import { describe, expect, test } from 'bun:test';
import {
  base64UrlToUint8Array,
  createVapidAuthHeader,
  encryptPushPayload,
  generateSenderKey,
  importEcdhPrivateKey,
  sendWebPush,
  uint8ArrayToBase64Url,
  vapidConfigFromEnv,
  type VapidConfig,
} from './webPush.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Vetor oficial do RFC 8291 §5 + Apêndice A.
const RFC8291 = {
  plaintext: 'When I grow up, I want to be a watermelon',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  senderPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  senderPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', ikm as BufferSource, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: info as BufferSource },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Lado do navegador (receptor) do RFC 8291: decifra o corpo `aes128gcm` de um registro. */
async function decryptPushBody(
  body: Uint8Array,
  uaPublicB64: string,
  uaPrivateB64: string,
  authB64: string,
): Promise<Uint8Array> {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const senderPublic = body.slice(21, 21 + idlen);
  const ciphertext = body.slice(21 + idlen);
  const uaPrivate = await importEcdhPrivateKey(uaPublicB64, uaPrivateB64);
  const senderKey = await crypto.subtle.importKey(
    'raw', senderPublic as BufferSource, { name: 'ECDH', namedCurve: 'P-256' }, false, [],
  );
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: senderKey }, uaPrivate, 256,
  ));
  const keyInfo = concat(encoder.encode('WebPush: info'), new Uint8Array([0]), base64UrlToUint8Array(uaPublicB64), senderPublic);
  const ikm = await hkdf(shared, base64UrlToUint8Array(authB64), keyInfo, 32);
  const cek = await hkdf(ikm, salt, concat(encoder.encode('Content-Encoding: aes128gcm'), new Uint8Array([0])), 16);
  const nonce = await hkdf(ikm, salt, concat(encoder.encode('Content-Encoding: nonce'), new Uint8Array([0])), 12);
  const aesKey = await crypto.subtle.importKey('raw', cek as BufferSource, 'AES-GCM', false, ['decrypt']);
  const record = new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: nonce as BufferSource, tagLength: 128 },
    aesKey,
    ciphertext as BufferSource,
  ));
  expect(record.at(-1)).toBe(0x02);
  return record.slice(0, -1);
}

async function makeVapidKeys(): Promise<VapidConfig> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'],
  ) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return {
    publicKey: uint8ArrayToBase64Url(raw),
    privateKey: String(jwk.d ?? ''),
    subject: 'mailto:ops@example.com',
  };
}

describe('[webPush] RFC 8291 (criptografia da mensagem)', () => {
  test('reproduz byte a byte o vetor do RFC 8291 §5', async () => {
    const sender = {
      privateKey: await importEcdhPrivateKey(RFC8291.senderPublic, RFC8291.senderPrivate),
      publicKey: base64UrlToUint8Array(RFC8291.senderPublic),
    };
    const out = await encryptPushPayload(
      encoder.encode(RFC8291.plaintext),
      RFC8291.uaPublic,
      RFC8291.auth,
      { sender, salt: base64UrlToUint8Array(RFC8291.salt) },
    );
    expect(out.length).toBe(144);
    expect(uint8ArrayToBase64Url(out)).toBe(RFC8291.body);
    // Cabeçalho: salt(16) || rs=4096(4) || idlen=65(1) || chave do remetente(65).
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    expect(view.getUint32(16, false)).toBe(4096);
    expect(out[20]).toBe(65);
    expect(uint8ArrayToBase64Url(out.slice(21, 86))).toBe(RFC8291.senderPublic);
  });

  test('o receptor decifra o payload e recupera o JSON original', async () => {
    const uaPair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'],
    ) as CryptoKeyPair;
    const uaPublic = uint8ArrayToBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', uaPair.publicKey)));
    const uaJwk = await crypto.subtle.exportKey('jwk', uaPair.privateKey);
    const auth = uint8ArrayToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    const payload = { title: 'Sinal B3 · WINZ26 compra', body: 'COMPRA 1 WINZ26 @ 130000 (90%) · paper, sem ordem real' };
    const body = await encryptPushPayload(
      encoder.encode(JSON.stringify(payload)), uaPublic, auth,
    );
    const plain = await decryptPushBody(body, uaPublic, String(uaJwk.d), auth);
    expect(JSON.parse(decoder.decode(plain))).toEqual(payload);
  });

  test('generateSenderKey gera ponto P-256 não comprimido', async () => {
    const sender = await generateSenderKey();
    expect(sender.publicKey.length).toBe(65);
    expect(sender.publicKey[0]).toBe(0x04);
  });

  test('rejeita chave pública, segredo de autenticação e payload inválidos', async () => {
    const key = await generateSenderKey();
    const salt = new Uint8Array(16);
    await expect(encryptPushPayload(new Uint8Array([1]), uint8ArrayToBase64Url(key.publicKey.slice(0, 64)), uint8ArrayToBase64Url(salt)))
      .rejects.toThrow('Chave pública do inscrito inválida');
    await expect(encryptPushPayload(new Uint8Array([1]), uint8ArrayToBase64Url(key.publicKey), uint8ArrayToBase64Url(new Uint8Array(8))))
      .rejects.toThrow('Segredo de autenticação do push inválido');
    await expect(encryptPushPayload(new Uint8Array(3001), uint8ArrayToBase64Url(key.publicKey), uint8ArrayToBase64Url(salt)))
      .rejects.toThrow('Payload de push grande demais');
    // Ponto de 65 bytes que não está na curva P-256.
    const offCurve = new Uint8Array(65);
    offCurve[0] = 0x04;
    offCurve.fill(0x01, 1);
    await expect(encryptPushPayload(
      new Uint8Array([1]), uint8ArrayToBase64Url(offCurve), uint8ArrayToBase64Url(salt),
    )).rejects.toThrow();
  });
});

describe('[webPush] VAPID (RFC 8292)', () => {
  test('gera JWT ES256 verificável com aud, exp e sub corretos', async () => {
    const keys = await makeVapidKeys();
    const nowMs = Date.parse('2026-12-27T12:00:00.000Z');
    const header = await createVapidAuthHeader('https://push.example.net/push/abc?token=1', keys.publicKey, keys.privateKey, keys.subject, nowMs);
    const match = /^vapid t=([^,]+), k=(.+)$/.exec(header);
    expect(match).not.toBeNull();
    expect(match![2]).toBe(keys.publicKey);
    const [h, p, s] = match![1].split('.');
    expect(JSON.parse(decoder.decode(base64UrlToUint8Array(h)))).toEqual({ typ: 'JWT', alg: 'ES256' });
    const claims = JSON.parse(decoder.decode(base64UrlToUint8Array(p)));
    expect(claims).toEqual({
      aud: 'https://push.example.net',
      exp: Math.floor(nowMs / 1000) + 12 * 3600,
      sub: keys.subject,
    });
    const verifyKey = await crypto.subtle.importKey(
      'raw', base64UrlToUint8Array(keys.publicKey) as BufferSource,
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
    );
    const signature = base64UrlToUint8Array(s);
    expect(signature.length).toBe(64);
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' }, verifyKey,
      signature as BufferSource, encoder.encode(`${h}.${p}`) as BufferSource,
    );
    expect(valid).toBe(true);
  });

  test('rejeita endpoint sem https e subject fora do formato', async () => {
    const keys = await makeVapidKeys();
    await expect(createVapidAuthHeader('http://push.example.net/x', keys.publicKey, keys.privateKey, keys.subject))
      .rejects.toThrow('Endpoint de push inválido');
    await expect(createVapidAuthHeader('https://push.example.net/x', keys.publicKey, keys.privateKey, 'ops@example.com'))
      .rejects.toThrow('VAPID_SUBJECT precisa ser mailto: ou https://');
    await expect(createVapidAuthHeader('nao-e-url', keys.publicKey, keys.privateKey, keys.subject))
      .rejects.toThrow('Endpoint de push inválido');
  });

  test('vapidConfigFromEnv exige as três variáveis e não devolve valores vazios', () => {
    const full: Record<string, string> = {
      VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:ops@example.com',
    };
    expect(vapidConfigFromEnv((name) => full[name])).toEqual({
      publicKey: 'pub', privateKey: 'priv', subject: 'mailto:ops@example.com',
    });
    expect(vapidConfigFromEnv(() => undefined)).toBeNull();
    expect(vapidConfigFromEnv((name) => (name === 'VAPID_SUBJECT' ? '   ' : full[name]))).toBeNull();
  });
});

describe('[webPush] envio HTTP', () => {
  test('envia POST com Authorization vapid, aes128gcm, TTL e corpo cifrado', async () => {
    const vapid = await makeVapidKeys();
    const uaPair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'],
    ) as CryptoKeyPair;
    const p256dh = uint8ArrayToBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', uaPair.publicKey)));
    const auth = uint8ArrayToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    const captured: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      captured.push({ url: String(input), init });
      return new Response(null, { status: 201 });
    }) as typeof fetch;

    const result = await sendWebPush(
      { endpoint: 'https://push.example.net/push/abc', p256dh, auth },
      { title: 'Sinal B3 · WINZ26 compra', body: 'COMPRA 1 WINZ26 @ 130000 (90%) · paper, sem ordem real', tag: 'b3-signal-1', url: '/' },
      vapid,
      { fetchImpl, nowMs: Date.parse('2026-12-27T12:00:00.000Z'), ttlSeconds: 90, urgency: 'high' },
    );

    expect(result).toEqual({ ok: true, status: 201 });
    expect(captured).toHaveLength(1);
    expect(captured[0].url).toBe('https://push.example.net/push/abc');
    expect(captured[0].init?.method).toBe('POST');
    const headers = captured[0].init?.headers as Record<string, string>;
    expect(headers.Authorization.startsWith('vapid t=')).toBe(true);
    expect(headers.Authorization).toContain(`, k=${vapid.publicKey}`);
    expect(headers['Content-Encoding']).toBe('aes128gcm');
    expect(headers['Content-Type']).toBe('application/octet-stream');
    expect(headers.TTL).toBe('90');
    expect(headers.Urgency).toBe('high');
    const body = captured[0].init?.body as Uint8Array;
    expect(body).toBeInstanceOf(Uint8Array);
    expect(body.length).toBeGreaterThan(86 + 16);
  });

  test('devolve ok=false e status quando o serviço de push recusa (ex.: 410 assinatura expirada)', async () => {
    const vapid = await makeVapidKeys();
    const uaPair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'],
    ) as CryptoKeyPair;
    const p256dh = uint8ArrayToBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', uaPair.publicKey)));
    const auth = uint8ArrayToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    const fetchImpl = (async () => new Response(null, { status: 410 })) as typeof fetch;
    const result = await sendWebPush(
      { endpoint: 'https://push.example.net/push/expirado', p256dh, auth },
      { title: 'Sinal B3', body: 'teste' },
      vapid,
      { fetchImpl },
    );
    expect(result).toEqual({ ok: false, status: 410 });
  });
});
