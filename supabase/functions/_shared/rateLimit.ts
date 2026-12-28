// Rate limiting middleware for Deno edge functions.
//
// Ordem de preferência:
// 1. RPC Postgres `public.consume_rate_limit` via PostgREST com a chave de
//    serviço (distribuído entre isolates; migration 20261227120000_rate_limit.sql).
// 2. `Deno.Kv` quando passado explicitamente pelo chamador.
// 3. Memória do isolate (fallback quando o RPC não está configurado ou falha).
//
// O fallback em memória é fail-open deliberado: uma indisponibilidade do banco
// não deve derrubar o chat/painel inteiro, mas o limite passa a valer só por
// isolate enquanto durar a falha (o erro é logado sem segredos).

export interface RateLimitConfig {
  maxRequests: number;
  windowMs: number;
  keyPrefix?: string;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetTime: number;
  totalRequests: number;
}

export interface DistributedRateLimit {
  url: string;
  serviceRoleKey: string;
}

export interface RateLimitOptions {
  /** `null` força o modo em memória; omitido resolve pelas variáveis de ambiente. */
  distributed?: DistributedRateLimit | null;
  fetchImpl?: typeof fetch;
}

const DEFAULT_CONFIG: RateLimitConfig = {
  maxRequests: 30,
  windowMs: 60_000, // 1 minute
  keyPrefix: 'ratelimit',
};

const MAX_WINDOW_MS = 10 * 60_000;
const MEMORY_MAX_KEYS = 5_000;
const MEMORY_PRUNE_EVERY = 200;
const RPC_TIMEOUT_MS = 2_500;

// In-memory fallback for environments without KV
const memoryStore = new Map<string, number[]>();
let memoryCalls = 0;

function readEnv(name: string): string | undefined {
  const deno = (globalThis as {
    Deno?: { env?: { get?: (key: string) => string | undefined } };
  }).Deno;
  try {
    return deno?.env?.get?.(name)?.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Configuração distribuída a partir do ambiente do Edge Runtime (nunca logada). */
export function distributedRateLimitFromEnv(): DistributedRateLimit | null {
  const url = readEnv('SUPABASE_URL');
  const serviceRoleKey = readEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceRoleKey) return null;
  return { url: url.replace(/\/+$/, ''), serviceRoleKey };
}

/** Converte a linha devolvida por `consume_rate_limit` (objeto ou array). */
export function parseDistributedRateLimit(payload: unknown): RateLimitResult | null {
  const row = Array.isArray(payload) ? payload[0] : payload;
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  if (typeof r.allowed !== 'boolean') return null;
  const remaining = Number(r.remaining);
  const resetTime = Number(r.reset_time);
  const totalRequests = Number(r.total_requests);
  if (![remaining, resetTime, totalRequests].every(Number.isFinite)) return null;
  return {
    allowed: r.allowed,
    remaining: Math.max(0, Math.floor(remaining)),
    resetTime,
    totalRequests: Math.max(0, Math.floor(totalRequests)),
  };
}

async function consumeDistributed(
  distributed: DistributedRateLimit,
  key: string,
  windowMs: number,
  maxRequests: number,
  fetchImpl: typeof fetch,
): Promise<RateLimitResult | null> {
  try {
    const baseUrl = distributed.url.replace(/\/+$/, '');
    const res = await fetchImpl(`${baseUrl}/rest/v1/rpc/consume_rate_limit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: distributed.serviceRoleKey,
        Authorization: `Bearer ${distributed.serviceRoleKey}`,
      },
      body: JSON.stringify({ p_key: key, p_window_ms: windowMs, p_max: maxRequests }),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!res.ok) {
      try { await res.body?.cancel(); } catch { /* corpo descartado */ }
      console.warn(`[rateLimit] RPC indisponível (HTTP ${res.status}); usando memória do isolate`);
      return null;
    }
    return parseDistributedRateLimit(await res.json());
  } catch {
    console.warn('[rateLimit] RPC indisponível; usando memória do isolate');
    return null;
  }
}

// FNV-1a de 32 bits (duas sementes → 64 bits em hexadecimal). Só serve para
// derivar um identificador pseudônimo e estável a partir do token; o token em
// si nunca é guardado no rate limiter.
function stableHash(value: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x85ebca6b) >>> 0;
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

function pruneMemory(now: number): void {
  for (const [key, timestamps] of memoryStore) {
    const last = timestamps[timestamps.length - 1] ?? 0;
    if (last === 0 || now - last > MAX_WINDOW_MS) memoryStore.delete(key);
  }
  // Se mesmo depois de remover os expirados o mapa passar do teto (ataque
  // com muitos identificadores distintos), descarta os mais antigos. O Map
  // preserva a ordem de inserção, então os primeiros são os mais velhos.
  while (memoryStore.size > MEMORY_MAX_KEYS) {
    const oldest = memoryStore.keys().next().value;
    if (oldest === undefined) break;
    memoryStore.delete(oldest);
  }
}

export async function checkRateLimit(
  identifier: string,
  config: Partial<RateLimitConfig> = {},
  kv?: Deno.Kv,
  options: RateLimitOptions = {},
): Promise<RateLimitResult> {
  const { maxRequests, windowMs, keyPrefix } = { ...DEFAULT_CONFIG, ...config };
  const window = Math.min(Math.max(1, windowMs), MAX_WINDOW_MS);
  const key = `${keyPrefix}:${identifier}`;
  const now = Date.now();
  const windowStart = now - window;

  if (!kv) {
    const distributed = options.distributed === undefined
      ? distributedRateLimitFromEnv()
      : options.distributed;
    if (distributed) {
      const result = await consumeDistributed(
        distributed, key, window, maxRequests, options.fetchImpl ?? fetch,
      );
      if (result) return result;
    }
  }

  let requests: number[];

  if (kv) {
    // Use Deno.Kv (persistent, works across instances)
    const entry = await kv.get<number[]>([key]);
    requests = entry.value?.filter(t => t > windowStart) || [];
    requests.push(now);
    await kv.set([key], requests);
  } else {
    // Fallback to in-memory (per-instance only). Limpa chaves antigas de
    // tempos em tempos e poda cada bucket para não crescer sem limite.
    memoryCalls += 1;
    if (memoryCalls % MEMORY_PRUNE_EVERY === 0 || memoryStore.size > MEMORY_MAX_KEYS) {
      pruneMemory(now);
    }
    requests = (memoryStore.get(key) || []).filter(t => t > windowStart);
    requests.push(now);
    // Um bucket só precisa guardar o suficiente para saber que estourou o
    // limite; sem isto, requisições bloqueadas em sequência cresceriam o array.
    if (requests.length > maxRequests + 1) requests = requests.slice(-(maxRequests + 1));
    memoryStore.set(key, requests);
  }

  const remaining = Math.max(0, maxRequests - requests.length);
  const resetTime = requests.length > 0 ? requests[0] + window : now + window;

  return {
    allowed: requests.length <= maxRequests,
    remaining,
    resetTime,
    totalRequests: requests.length,
  };
}

/** Somente para testes: limpa o estado em memória e informa quantas chaves há. */
export function resetRateLimitMemory(): void {
  memoryStore.clear();
  memoryCalls = 0;
}

export function rateLimitMemorySize(): number {
  return memoryStore.size;
}

export function rateLimitHeaders(result: RateLimitResult): HeadersInit {
  return {
    'X-RateLimit-Limit': String(result.totalRequests + result.remaining),
    'X-RateLimit-Remaining': String(result.remaining),
    'X-RateLimit-Reset': String(Math.ceil(result.resetTime / 1000)),
    'Retry-After': result.allowed ? '0' : String(Math.ceil((result.resetTime - Date.now()) / 1000)),
  };
}

export function createRateLimitResponse(result: RateLimitResult, corsHeaders: HeadersInit = {}): Response {
  return new Response(
    JSON.stringify({
      error: 'Rate limit exceeded',
      retryAfter: Math.ceil((result.resetTime - Date.now()) / 1000),
    }),
    {
      status: 429,
      headers: {
        'Content-Type': 'application/json',
        ...rateLimitHeaders(result),
        ...corsHeaders,
      },
    }
  );
}

// Helper to extract client identifier from request
export function getClientIdentifier(req: Request): string {
  // Priority: authenticated user > API key > IP. O hash usa o valor completo:
  // o prefixo dos JWTs é sempre igual, então truncar o token fazia todos os
  // usuários caírem no mesmo bucket.
  const authHeader = req.headers.get('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    return `user:${stableHash(authHeader.slice(7).trim())}`;
  }

  const apiKey = req.headers.get('x-api-key');
  if (apiKey) {
    return `apikey:${stableHash(apiKey)}`;
  }

  // X-Forwarded-For pode trazer valores enviados pelo cliente à esquerda; o
  // proxy acrescenta o IP real à direita, então usamos o último valor.
  const forwarded = (req.headers.get('x-forwarded-for') || '')
    .split(',').map((part) => part.trim()).filter(Boolean);
  const ip = forwarded[forwarded.length - 1] || req.headers.get('x-real-ip')?.trim() || 'unknown';
  return `ip:${ip.slice(0, 64)}`;
}
