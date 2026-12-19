// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  CREDENTIAL_EXCHANGES,
  credentialHint,
  decryptCredentialPayload,
  encryptCredentialPayload,
  envWithStoredCredential,
  hasCompleteStoredCredential,
  isCredentialExchange,
  requiresPassphrase,
  validateCredentialInput,
} from '../../supabase/functions/_shared/exchangeKeys';

describe('credenciais de exchange', () => {
  it('aceita apenas corretoras do roteador (sem B3 e sem Bybit nativo)', () => {
    expect(isCredentialExchange('BINANCE')).toBe(true);
    expect(isCredentialExchange('OKX')).toBe(true);
    expect(isCredentialExchange('BINANCE_TESTNET')).toBe(true);
    expect(isCredentialExchange('B3')).toBe(false);
    expect(isCredentialExchange('BYBIT')).toBe(false);
    expect(isCredentialExchange('binance')).toBe(false);
    expect(Object.keys(CREDENTIAL_EXCHANGES)).toHaveLength(7);
  });

  it('valida chave, segredo e passphrase quando exigida', () => {
    expect(validateCredentialInput({
      exchange: 'BINANCE', apiKey: '  ABCDEFGH1234  ', apiSecret: ' SECRET12345 ', passphrase: 'ignorada',
    })).toEqual({
      ok: true,
      value: { exchange: 'BINANCE', apiKey: 'ABCDEFGH1234', apiSecret: 'SECRET12345', passphrase: '' },
    });
    expect(requiresPassphrase('OKX')).toBe(true);
    expect(requiresPassphrase('BINANCE')).toBe(false);
    expect(validateCredentialInput({
      exchange: 'OKX', apiKey: 'ABCDEFGH1234', apiSecret: 'SECRET12345',
    })).toEqual({ ok: false, error: 'Esta corretora exige a passphrase da API (mínimo 4 caracteres).' });
    expect(validateCredentialInput({
      exchange: 'OKX', apiKey: 'ABCDEFGH1234', apiSecret: 'SECRET12345', passphrase: 'frase',
    })).toMatchObject({ ok: true, value: { passphrase: 'frase' } });
    expect(validateCredentialInput({
      exchange: 'BINANCE', apiKey: 'curta', apiSecret: 'SECRET12345',
    }).ok).toBe(false);
    expect(validateCredentialInput({
      exchange: 'BINANCE', apiKey: 'ABCDEFGH1234', apiSecret: 'SECRET12345\nDROP',
    }).ok).toBe(false);
    expect(validateCredentialInput({
      exchange: 'B3', apiKey: 'ABCDEFGH1234', apiSecret: 'SECRET12345',
    }).ok).toBe(false);
    expect(validateCredentialInput({
      exchange: 'BINANCE', apiKey: 'ABCDEFGH1234', apiSecret: 'x'.repeat(300),
    }).ok).toBe(false);
  });

  it('mostra apenas os 4 últimos caracteres da chave', () => {
    expect(credentialHint('ABCDEFGH1234')).toBe('••••1234');
    expect(credentialHint('AB')).toBe('••••');
  });

  it('cifra e decifra o payload; segredo errado ou texto adulterado falha', async () => {
    const payload = { key: 'minha-chave-1234', secret: 'meu-segredo-super', passphrase: 'frase' };
    const encrypted = await encryptCredentialPayload(payload, 'service-role-key');
    expect(encrypted).not.toContain('minha-chave');
    expect(encrypted).not.toContain('meu-segredo');
    await expect(decryptCredentialPayload(encrypted, 'service-role-key')).resolves.toEqual(payload);
    expect(await decryptCredentialPayload(encrypted, 'outro-segredo')).toBeNull();
    const tampered = `${encrypted.slice(0, -4)}AAAA`;
    expect(await decryptCredentialPayload(tampered, 'service-role-key')).toBeNull();
    expect(await decryptCredentialPayload('invalido', 'service-role-key')).toBeNull();
    expect(await decryptCredentialPayload(encrypted, '')).toBeNull();
  });

  it('usa nonce aleatório: o mesmo payload gera ciphertexts diferentes', async () => {
    const payload = { key: 'chave-1234', secret: 'segredo-1234', passphrase: '' };
    const a = await encryptCredentialPayload(payload, 'segredo');
    const b = await encryptCredentialPayload(payload, 'segredo');
    expect(a).not.toBe(b);
  });

  it('leitor de ambiente prioriza a credencial salva e mantém as flags do servidor', () => {
    const base = (name: string) => ({ BINANCE_ENABLE_LIVE: 'false' } as Record<string, string>)[name];
    const stored = { key: 'chave-salva', secret: 'segredo-salvo', passphrase: '' };
    const read = envWithStoredCredential(CREDENTIAL_EXCHANGES.BINANCE, stored, base);
    expect(read('BINANCE_API_KEY')).toBe('chave-salva');
    expect(read('BINANCE_API_SECRET')).toBe('segredo-salvo');
    expect(read('BINANCE_ENABLE_LIVE')).toBe('false');
    expect(read('OUTRA_COISA')).toBeUndefined();
    // Sem credencial salva, cai no ambiente.
    const fallback = envWithStoredCredential(CREDENTIAL_EXCHANGES.BINANCE, null, (name) => name === 'BINANCE_API_KEY' ? 'env' : undefined);
    expect(fallback('BINANCE_API_KEY')).toBe('env');
  });

  it('credencial salva só está completa com passphrase nas corretoras que exigem', () => {
    expect(hasCompleteStoredCredential(CREDENTIAL_EXCHANGES.OKX, { key: 'k', secret: 's', passphrase: '' })).toBe(false);
    expect(hasCompleteStoredCredential(CREDENTIAL_EXCHANGES.OKX, { key: 'k', secret: 's', passphrase: 'p' })).toBe(true);
    expect(hasCompleteStoredCredential(CREDENTIAL_EXCHANGES.BINANCE, { key: 'k', secret: 's', passphrase: '' })).toBe(true);
    expect(hasCompleteStoredCredential(CREDENTIAL_EXCHANGES.BINANCE, null)).toBe(false);
  });
});
