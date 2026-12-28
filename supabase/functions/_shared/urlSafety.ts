// Guarda SSRF para leituras de URL (fetch_page, transcrições, notícias).
// Valida a URL e os IPs resolvidos ANTES de cada salto de redirect; nunca usa
// redirect automático nem aceita redes privadas/metadados.
//
// Risco residual aceito (documentado em roadmap.md): a validação consulta o
// DNS via DoH e o `fetch` faz a própria resolução, então um domínio hostil
// pode devolver IP público no DoH e privado na conexão (DNS rebinding). A
// defesa completa exigiria fixar o IP validado no socket (não disponível no
// runtime das Edge Functions); por isso a lista de URLs é restrita a fontes
// conhecidas e cada salto é revalidado.

export type DnsKind = 'A' | 'AAAA';
export type DnsResolver = (hostname: string, kind: DnsKind) => Promise<string[]>;
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const MAX_REDIRECTS = 4;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan', '.intranet', '.corp'];
// Cloudflare primeiro; Google como fallback. Ambos respondem JSON no mesmo
// formato (Answer[].type 1=A, 28=AAAA). Se todos falharem, a exceção propaga e
// `assertPublicHttpUrl` falha fechado.
const DOH_ENDPOINTS = [
  'https://cloudflare-dns.com/dns-query',
  'https://dns.google/resolve',
];

export class UnsafeUrlError extends Error {
  constructor(message = 'URL inválida ou não pública.') {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

function parseIPv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n >= 0 && n <= 255) ? parts : null;
}

/** `false` para IPs privados/reservados; `null` se não for IPv4 válido. */
export function isPrivateIPv4(host: string): boolean | null {
  const p = parseIPv4(host);
  if (!p) return null;
  const [a, b, c] = p;
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127) // CGNAT
    || (a === 169 && b === 254) // link-local / metadata
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0 && c === 0)
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19)) // benchmark
    || (a === 198 && b === 51 && c === 100) // documentação
    || (a === 203 && b === 0 && c === 113); // documentação
}

export function isPublicIPv4(host: string): boolean {
  return isPrivateIPv4(host) === false;
}

/** Só aceita unicast global (2000::/3), excluindo 6to4, Teredo e documentação. */
export function isPublicIPv6(raw: string): boolean {
  const h = raw.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h.includes(':')) return false;
  if (!/^[23][0-9a-f]{3}:/.test(h)) return false;
  if (h.startsWith('2001:db8:') || h.startsWith('2001:0:') || h.startsWith('2002:')) return false;
  return true;
}

/**
 * Validação sintática (sem DNS): esquema http(s), porta padrão, sem
 * credenciais na URL, host com domínio (bloqueia nomes internos de uma tag só)
 * e IP literal precisa ser público. IPv6 literal que não seja global é negado.
 */
export function isPublicHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== '80' && u.port !== '443') return false;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!h) return false;
    if (h.includes(':')) return isPublicIPv6(h);
    if (parseIPv4(h)) return isPublicIPv4(h);
    if (!h.includes('.')) return false;
    if (h === 'localhost' || BLOCKED_SUFFIXES.some((s) => h.endsWith(s))) return false;
    return true;
  } catch { return false; }
}

export function parseDohAddresses(payload: unknown): string[] {
  const answers = (payload as { Answer?: Array<{ data?: unknown; type?: unknown }> } | null)?.Answer;
  if (!Array.isArray(answers)) return [];
  return answers
    .filter((a) => (a?.type === 1 || a?.type === 28) && typeof a?.data === 'string')
    .map((a) => String(a.data).trim());
}

/**
 * DNS-over-HTTPS (JSON) com fallback Cloudflare → Google. Cada provedor é
 * tentado em sequência; se algum responder OK, o resultado vale (inclusive
 * lista vazia = domínio sem registro). Se todos falharem, lança erro para o
 * chamador falhar fechado.
 */
export function createDohResolver(fetchImpl: FetchLike = fetch as FetchLike): DnsResolver {
  return async (hostname, kind) => {
    let lastError: unknown = new Error('DoH indisponível');
    for (const endpoint of DOH_ENDPOINTS) {
      try {
        const res = await fetchImpl(`${endpoint}?name=${encodeURIComponent(hostname)}&type=${kind}`, {
          headers: { accept: 'application/dns-json' },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) {
          try { await res.body?.cancel(); } catch { /* corpo descartado */ }
          lastError = new Error(`DoH HTTP ${res.status}`);
          continue;
        }
        return parseDohAddresses(await res.json());
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('DoH indisponível');
  };
}

/** Resolvedor padrão da aplicação (Cloudflare com fallback Google). */
export const dohResolver: DnsResolver = createDohResolver();

/**
 * Valida URL + resolução DNS. Rejeita se não houver endereço ou se QUALQUER
 * endereço resolvido (A ou AAAA) for privado/reservado.
 */
export async function assertPublicHttpUrl(raw: string, resolve: DnsResolver = dohResolver): Promise<URL> {
  if (!isPublicHttpUrl(raw)) throw new UnsafeUrlError();
  const url = new URL(raw);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host.includes(':') || parseIPv4(host)) return url; // literal já validado acima
  let addresses: string[];
  try {
    const [a, aaaa] = await Promise.all([resolve(host, 'A'), resolve(host, 'AAAA')]);
    addresses = [...a, ...aaaa];
  } catch {
    throw new UnsafeUrlError('Não foi possível validar a fonte.');
  }
  if (addresses.length === 0) throw new UnsafeUrlError('Não foi possível validar a fonte.');
  for (const ip of addresses) {
    const ok = ip.includes(':') ? isPublicIPv6(ip) : isPublicIPv4(ip);
    if (!ok) throw new UnsafeUrlError();
  }
  return url;
}

export type SafeFetchOptions = {
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRedirects?: number;
  resolve?: DnsResolver;
  fetchImpl?: FetchLike;
};

/**
 * GET com redirect manual: cada salto (inclusive o relativo) é validado de
 * novo antes de ser buscado. Lança UnsafeUrlError para destino bloqueado ou
 * excesso de redirecionamentos.
 */
export async function safeFetch(raw: string, options: SafeFetchOptions = {}): Promise<Response> {
  const {
    headers = {}, timeoutMs = 15000, maxRedirects = MAX_REDIRECTS,
    resolve = dohResolver, fetchImpl = fetch as FetchLike,
  } = options;
  let current = raw;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const url = await assertPublicHttpUrl(current, resolve);
    const res = await fetchImpl(url.toString(), {
      headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
    });
    if (!REDIRECT_STATUSES.has(res.status)) return res;
    const location = res.headers.get('location');
    try { await res.body?.cancel(); } catch { /* corpo do redirect descartado */ }
    if (!location) throw new UnsafeUrlError();
    if (hop === maxRedirects) throw new UnsafeUrlError('Muitos redirecionamentos.');
    current = new URL(location, url).toString();
  }
  throw new UnsafeUrlError('Muitos redirecionamentos.');
}
