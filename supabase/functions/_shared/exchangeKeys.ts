/**
 * Credenciais de exchange cadastradas pelo administrador na tela de APIs.
 *
 * Este modulo e puro (sem Deno/Supabase) para ser testavel: valida os campos,
 * cifra o payload com AES-GCM (chave derivada do segredo service_role por
 * HKDF-SHA256) e monta o leitor de ambiente que o roteador multi-exchange usa.
 * Chaves e segredos nunca voltam para o navegador depois de salvos.
 */

export const CREDENTIAL_EXCHANGES = {
  BINANCE: { keyEnv: 'BINANCE_API_KEY', secretEnv: 'BINANCE_API_SECRET', passphraseEnv: null },
  OKX: { keyEnv: 'OKX_API_KEY', secretEnv: 'OKX_API_SECRET', passphraseEnv: 'OKX_API_PASSPHRASE' },
  BITGET: { keyEnv: 'BITGET_API_KEY', secretEnv: 'BITGET_API_SECRET', passphraseEnv: 'BITGET_API_PASSPHRASE' },
  KUCOIN: { keyEnv: 'KUCOIN_API_KEY', secretEnv: 'KUCOIN_API_SECRET', passphraseEnv: 'KUCOIN_API_PASSPHRASE' },
  GATEIO: { keyEnv: 'GATEIO_API_KEY', secretEnv: 'GATEIO_API_SECRET', passphraseEnv: null },
  BINANCE_TESTNET: { keyEnv: 'BINANCE_TESTNET_API_KEY', secretEnv: 'BINANCE_TESTNET_API_SECRET', passphraseEnv: null },
  BYBIT_TESTNET: { keyEnv: 'BYBIT_TESTNET_API_KEY', secretEnv: 'BYBIT_TESTNET_API_SECRET', passphraseEnv: null },
} as const;

export type CredentialExchangeId = keyof typeof CREDENTIAL_EXCHANGES;

export type ExchangeCredentialsInput = {
  exchange: string;
  apiKey: string;
  apiSecret: string;
  passphrase?: string;
};

export type SanitizedExchangeCredentials = {
  exchange: CredentialExchangeId;
  apiKey: string;
  apiSecret: string;
  passphrase: string;
};

export type StoredExchangeCredentials = {
  key: string;
  secret: string;
  passphrase: string;
};

export type EnvReader = (name: string) => string | undefined;

export const CREDENTIAL_MAX_LENGTH = 256;
const KEY_MIN_LENGTH = 8;
const SECRET_MIN_LENGTH = 8;
const PASSPHRASE_MIN_LENGTH = 4;

export function isCredentialExchange(value: unknown): value is CredentialExchangeId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CREDENTIAL_EXCHANGES, value);
}

export function requiresPassphrase(exchange: string): boolean {
  return isCredentialExchange(exchange) && CREDENTIAL_EXCHANGES[exchange].passphraseEnv !== null;
}

/** Remove espacos das pontas e recusa vazio, excesso de tamanho ou quebras de linha. */
function cleanField(value: unknown, minLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < minLength || trimmed.length > CREDENTIAL_MAX_LENGTH) return null;
  if (/[\r\n\0]/.test(trimmed)) return null;
  return trimmed;
}

export function validateCredentialInput(
  input: unknown,
): { ok: true; value: SanitizedExchangeCredentials } | { ok: false; error: string } {
  const record = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const exchange = record.exchange;
  if (!isCredentialExchange(exchange)) {
    return { ok: false, error: 'Corretora não suportada para cadastro de API.' };
  }
  const apiKey = cleanField(record.apiKey, KEY_MIN_LENGTH);
  if (!apiKey) return { ok: false, error: 'Informe uma API Key válida (8 a 256 caracteres, sem quebras de linha).' };
  const apiSecret = cleanField(record.apiSecret, SECRET_MIN_LENGTH);
  if (!apiSecret) return { ok: false, error: 'Informe uma API Secret válida (8 a 256 caracteres, sem quebras de linha).' };
  const passphrase = cleanField(record.passphrase, PASSPHRASE_MIN_LENGTH);
  if (requiresPassphrase(exchange) && !passphrase) {
    return { ok: false, error: 'Esta corretora exige a passphrase da API (mínimo 4 caracteres).' };
  }
  return {
    ok: true,
    value: {
      exchange,
      apiKey,
      apiSecret,
      passphrase: requiresPassphrase(exchange) ? (passphrase as string) : '',
    },
  };
}

/** Mostra apenas os 4 ultimos caracteres da chave; nunca o segredo. */
export function credentialHint(apiKey: string): string {
  return apiKey.length >= 4 ? `••••${apiKey.slice(-4)}` : '••••';
}

const KEY_SALT = 'exchange-credentials-v1';
const KEY_INFO = 'aes-256-gcm';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function deriveEncryptionKey(secret: string): Promise<CryptoKey> {
  if (!secret) throw new Error('Segredo de cifra ausente');
  const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(KEY_SALT), info: encoder.encode(KEY_INFO) },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function encryptCredentialPayload(
  payload: StoredExchangeCredentials,
  secret: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveEncryptionKey(secret);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(JSON.stringify({ key: payload.key, secret: payload.secret, passphrase: payload.passphrase })),
  );
  const combined = new Uint8Array(iv.length + ciphertext.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(ciphertext), iv.length);
  return bytesToBase64(combined);
}

export async function decryptCredentialPayload(
  encrypted: string,
  secret: string,
): Promise<StoredExchangeCredentials | null> {
  if (!encrypted || !secret) return null;
  try {
    const combined = base64ToBytes(encrypted);
    if (combined.length <= 12) return null;
    const iv = combined.slice(0, 12);
    const ciphertext = combined.slice(12);
    const key = await deriveEncryptionKey(secret);
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    const parsed = JSON.parse(decoder.decode(plaintext)) as Partial<StoredExchangeCredentials>;
    if (typeof parsed.key !== 'string' || typeof parsed.secret !== 'string' || typeof parsed.passphrase !== 'string') {
      return null;
    }
    if (!parsed.key || !parsed.secret) return null;
    return { key: parsed.key, secret: parsed.secret, passphrase: parsed.passphrase };
  } catch {
    return null;
  }
}

/**
 * Leitor de ambiente que prioriza a credencial salva pelo usuario e cai para
 * o ambiente do servidor no restante (inclusive nas flags *_ENABLE_LIVE).
 */
export function envWithStoredCredential(
  envNames: { keyEnv: string; secretEnv: string; passphraseEnv?: string | null },
  stored: StoredExchangeCredentials | null | undefined,
  base?: EnvReader,
): EnvReader {
  return (name: string) => {
    if (stored) {
      if (name === envNames.keyEnv) return stored.key;
      if (name === envNames.secretEnv) return stored.secret;
      if (envNames.passphraseEnv && name === envNames.passphraseEnv) return stored.passphrase || undefined;
    }
    return base ? base(name) : undefined;
  };
}

export function hasCompleteStoredCredential(
  envNames: { keyEnv: string; secretEnv: string; passphraseEnv?: string | null },
  stored: StoredExchangeCredentials | null | undefined,
): boolean {
  if (!stored || !stored.key || !stored.secret) return false;
  if (envNames.passphraseEnv && !stored.passphrase) return false;
  return true;
}
