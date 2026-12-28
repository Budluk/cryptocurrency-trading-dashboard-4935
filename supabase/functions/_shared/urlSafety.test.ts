import { describe, expect, test } from 'bun:test';
import {
  assertPublicHttpUrl,
  createDohResolver,
  isPrivateIPv4,
  isPublicHttpUrl,
  isPublicIPv4,
  isPublicIPv6,
  parseDohAddresses,
  safeFetch,
  UnsafeUrlError,
  type DnsResolver,
  type FetchLike,
} from './urlSafety.ts';

const publicDns: DnsResolver = async (_host, kind) => (kind === 'A' ? ['93.184.216.34'] : []);
const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });

describe('[urlSafety] validação sintática da URL', () => {
  test('aceita http(s) público com porta padrão', () => {
    expect(isPublicHttpUrl('https://www.infomoney.com.br/feed/')).toBe(true);
    expect(isPublicHttpUrl('http://example.com/a?b=c#d')).toBe(true);
    expect(isPublicHttpUrl('https://example.com:443/x')).toBe(true);
    expect(isPublicHttpUrl('https://93.184.216.34/x')).toBe(true);
  });

  test('bloqueia esquemas, credenciais, portas não padrão e nomes internos', () => {
    for (const url of [
      'file:///etc/passwd',
      'ftp://example.com/arquivo',
      'javascript:alert(1)',
      'http://localhost/',
      'http://api.localhost/',
      'http://printer.local/',
      'http://metadata.google.internal/',
      'http://intranet/',
      'http://user:pass@example.com/',
      'http://example.com:22/',
      'http://example.com:8080/',
    ]) expect(isPublicHttpUrl(url)).toBe(false);
  });

  test('bloqueia IPv4 privado/reservado e formas numéricas que o parser normaliza', () => {
    for (const url of [
      'http://127.0.0.1/',
      'http://10.0.0.1/',
      'http://172.16.0.1/',
      'http://172.31.255.255/',
      'http://192.168.0.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://100.64.0.1/',
      'http://0.0.0.0/',
      'http://224.0.0.1/',
      'http://0x7f000001/',
      'http://2130706433/',
      'http://0177.0.0.1/',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[fe80::1]/',
      'http://[fc00::1]/',
    ]) expect(isPublicHttpUrl(url)).toBe(false);
  });

  test('classificação de IPs', () => {
    expect(isPrivateIPv4('8.8.8.8')).toBe(false);
    expect(isPrivateIPv4('10.1.2.3')).toBe(true);
    expect(isPrivateIPv4('not-an-ip')).toBeNull();
    expect(isPublicIPv4('93.184.216.34')).toBe(true);
    expect(isPublicIPv6('2606:2800:21f:cb07:6820:80da:af6b:8b2c')).toBe(true);
    expect(isPublicIPv6('2001:db8::1')).toBe(false);
    expect(isPublicIPv6('::1')).toBe(false);
  });
});

describe('[urlSafety] resolução DNS e redirects', () => {
  test('rejeita host cujo DNS resolve para IP privado (A ou AAAA) sem chamar fetch', async () => {
    let called = 0;
    const fetchImpl: FetchLike = async () => { called += 1; return new Response('ok'); };
    const toPrivate: DnsResolver = async (_h, kind) => (kind === 'A' ? ['127.0.0.1'] : []);
    await expect(safeFetch('https://interno.example/', { resolve: toPrivate, fetchImpl })).rejects.toThrow(UnsafeUrlError);

    const mixed: DnsResolver = async (_h, kind) => (kind === 'A' ? ['93.184.216.34'] : ['fd00::1']);
    await expect(safeFetch('https://misto.example/', { resolve: mixed, fetchImpl })).rejects.toThrow(UnsafeUrlError);

    const mapped: DnsResolver = async (_h, kind) => (kind === 'A' ? ['93.184.216.34'] : ['::ffff:10.0.0.1']);
    await expect(safeFetch('https://mapeado.example/', { resolve: mapped, fetchImpl })).rejects.toThrow(UnsafeUrlError);
    expect(called).toBe(0);
  });

  test('falha fechado quando o DNS não responde ou não devolve endereço', async () => {
    const fetchImpl: FetchLike = async () => new Response('não deveria buscar');
    const failing: DnsResolver = async () => { throw new Error('timeout'); };
    await expect(assertPublicHttpUrl('https://sem-dns.example/', failing)).rejects.toThrow(UnsafeUrlError);
    const empty: DnsResolver = async () => [];
    await expect(assertPublicHttpUrl('https://vazio.example/', empty)).rejects.toThrow(UnsafeUrlError);
  });

  test('IP literal público não consulta DNS', async () => {
    const resolve: DnsResolver = async () => { throw new Error('não deveria consultar'); };
    const url = await assertPublicHttpUrl('https://93.184.216.34/pagina', resolve);
    expect(url.hostname).toBe('93.184.216.34');
  });

  test('segue redirect público usando redirect manual e devolve a resposta final', async () => {
    const seen: Array<{ url: string; redirect: RequestRedirect | undefined }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      seen.push({ url, redirect: init?.redirect });
      if (seen.length === 1) return redirect('/segunda');
      if (seen.length === 2) return redirect('https://outro.example/final', 301);
      return new Response('conteúdo final', { status: 200 });
    };
    const res = await safeFetch('https://inicial.example/pagina', { resolve: publicDns, fetchImpl });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('conteúdo final');
    expect(seen.map((s) => s.url)).toEqual([
      'https://inicial.example/pagina',
      'https://inicial.example/segunda',
      'https://outro.example/final',
    ]);
    expect(seen.every((s) => s.redirect === 'manual')).toBe(true);
  });

  test('bloqueia redirect para IP privado ou host interno', async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (url.startsWith('https://publico.example')) return redirect('http://169.254.169.254/latest/meta-data/');
      throw new Error('não deveria buscar o destino bloqueado');
    };
    await expect(safeFetch('https://publico.example/', { resolve: publicDns, fetchImpl })).rejects.toThrow(UnsafeUrlError);

    const chained: FetchLike = async (url) => {
      if (url.startsWith('https://publico.example')) return redirect('http://localhost:8080/admin');
      throw new Error('não deveria buscar o destino bloqueado');
    };
    await expect(safeFetch('https://publico.example/', { resolve: publicDns, fetchImpl: chained })).rejects.toThrow(UnsafeUrlError);
  });

  test('bloqueia redirect para hostname que resolve para IP privado', async () => {
    const resolve: DnsResolver = async (host, kind) => {
      if (host === 'rebind.example') return kind === 'A' ? ['10.0.0.8'] : [];
      return kind === 'A' ? ['93.184.216.34'] : [];
    };
    let calls = 0;
    const fetchImpl: FetchLike = async () => { calls += 1; return redirect('https://rebind.example/x'); };
    await expect(safeFetch('https://publico.example/', { resolve, fetchImpl })).rejects.toThrow(UnsafeUrlError);
    expect(calls).toBe(1);
  });

  test('limita a quantidade de redirects e rejeita redirect sem Location', async () => {
    let calls = 0;
    const looping: FetchLike = async () => { calls += 1; return redirect(`https://publico.example/salto-${calls}`); };
    await expect(safeFetch('https://publico.example/', { resolve: publicDns, fetchImpl: looping, maxRedirects: 2 })).rejects.toThrow(UnsafeUrlError);
    expect(calls).toBe(3);

    const noLocation: FetchLike = async () => new Response(null, { status: 302 });
    await expect(safeFetch('https://publico.example/', { resolve: publicDns, fetchImpl: noLocation })).rejects.toThrow(UnsafeUrlError);
  });

  test('respostas de erro HTTP são devolvidas ao chamador (sem virar exceção)', async () => {
    const fetchImpl: FetchLike = async () => new Response('não encontrado', { status: 404 });
    const res = await safeFetch('https://publico.example/nao-existe', { resolve: publicDns, fetchImpl });
    expect(res.status).toBe(404);
  });

  test('parseDohAddresses usa apenas registros A/AAAA', () => {
    expect(parseDohAddresses({
      Answer: [
        { name: 'exemplo.com', type: 5, data: 'alias.exemplo.com' },
        { name: 'exemplo.com', type: 1, data: '93.184.216.34' },
        { name: 'exemplo.com', type: 28, data: '2606:2800:220:1:248:1893:25c8:1946' },
        { type: 16, data: 'texto' },
      ],
    })).toEqual(['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']);
    expect(parseDohAddresses(null)).toEqual([]);
    expect(parseDohAddresses({ Answer: 'x' })).toEqual([]);
  });
});

describe('[urlSafety] DoH com fallback Cloudflare → Google', () => {
  test('usa o Google quando o Cloudflare falha (HTTP ou rede)', async () => {
    for (const cloudflareFailure of ['http', 'network'] as const) {
      const seen: string[] = [];
      const fetchImpl: FetchLike = async (url) => {
        seen.push(url);
        if (url.startsWith('https://cloudflare-dns.com/')) {
          if (cloudflareFailure === 'http') return new Response('indisponível', { status: 503 });
          throw new Error('timeout');
        }
        return new Response(JSON.stringify({
          Answer: [{ type: 1, data: '93.184.216.34' }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };
      const resolve = createDohResolver(fetchImpl);
      await expect(resolve('exemplo.com', 'A')).resolves.toEqual(['93.184.216.34']);
      expect(seen[0]).toContain('cloudflare-dns.com');
      expect(seen[1]).toBe('https://dns.google/resolve?name=exemplo.com&type=A');
    }
  });

  test('não consulta o Google quando o Cloudflare responde', async () => {
    const seen: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      seen.push(url);
      return new Response(JSON.stringify({ Answer: [] }), { status: 200 });
    };
    await expect(createDohResolver(fetchImpl)('vazio.example', 'AAAA')).resolves.toEqual([]);
    expect(seen).toHaveLength(1);
  });

  test('falha fechado quando os dois provedores falham', async () => {
    const fetchImpl: FetchLike = async () => { throw new Error('rede fora'); };
    const resolve = createDohResolver(fetchImpl);
    await expect(assertPublicHttpUrl('https://exemplo.com/', resolve)).rejects.toThrow(UnsafeUrlError);
  });

  test('fallback também barra IP privado devolvido pelo Google', async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (url.startsWith('https://cloudflare-dns.com/')) return new Response('erro', { status: 502 });
      return new Response(JSON.stringify({ Answer: [{ type: 1, data: '10.0.0.7' }] }), { status: 200 });
    };
    let called = 0;
    const f: FetchLike = async () => { called += 1; return new Response('não deveria buscar'); };
    await expect(safeFetch('https://interno.example/', { resolve: createDohResolver(fetchImpl), fetchImpl: f })).rejects.toThrow(UnsafeUrlError);
    expect(called).toBe(0);
  });
});
