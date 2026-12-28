import { afterEach, describe, expect, it, vi } from 'vitest';
import { urlBase64ToUint8Array } from './b3Push';

describe('b3Push', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('converte base64url (com - e _) em bytes', () => {
    const bytes = urlBase64ToUint8Array('-_8');
    expect(Array.from(bytes)).toEqual([0xfb, 0xff]);
    const padded = urlBase64ToUint8Array('AQID');
    expect(Array.from(padded)).toEqual([1, 2, 3]);
  });

  it('rejeita chave vazia ou com caractere inválido', () => {
    expect(() => urlBase64ToUint8Array('')).toThrow('Chave VAPID inválida');
    expect(() => urlBase64ToUint8Array('nao*valido')).toThrow('Chave VAPID inválida');
  });

  it("informa 'no-vapid' quando VITE_VAPID_PUBLIC_KEY não está definida", async () => {
    vi.resetModules();
    vi.stubEnv('VITE_VAPID_PUBLIC_KEY', '');
    const mod = await import('./b3Push');
    expect(mod.b3PushSupport()).toBe('no-vapid');
    expect(await mod.subscribeB3Push()).toBe('no-vapid');
  });

  it("informa 'no-vapid' para chave que não é ponto P-256 não comprimido (65 bytes, 0x04)", async () => {
    vi.resetModules();
    vi.stubEnv('VITE_VAPID_PUBLIC_KEY', btoa('curta').replace(/=+$/g, ''));
    const mod = await import('./b3Push');
    expect(mod.b3PushSupport()).toBe('no-vapid');
    vi.resetModules();
    const sessentaCinco = new Uint8Array(65);
    sessentaCinco[0] = 0x02; // prefixo errado (deveria ser 0x04)
    vi.stubEnv('VITE_VAPID_PUBLIC_KEY', Buffer.from(sessentaCinco).toString('base64url'));
    const mod2 = await import('./b3Push');
    expect(mod2.b3PushSupport()).toBe('no-vapid');
  });

  it('chave P-256 bem formada não retorna no-vapid (jsdom não tem serviceWorker/PushManager)', async () => {
    vi.resetModules();
    const valida = new Uint8Array(65);
    valida[0] = 0x04;
    vi.stubEnv('VITE_VAPID_PUBLIC_KEY', Buffer.from(valida).toString('base64url'));
    const mod = await import('./b3Push');
    const support = mod.b3PushSupport();
    expect(support).not.toBe('no-vapid');
    expect(['ready', 'insecure', 'unsupported']).toContain(support);
  });
});
