// CORS restrito por origem. Chamadas sem Origin (webhooks, service role,
// smoke/curl, E2E) continuam permitidas; o navegador só recebe permissão de
// leitura quando a origem está na lista. ALLOWED_ORIGINS (separado por
// vírgula) acrescenta origens extras (domínio próprio, preview etc.).
const DEFAULT_ALLOWED_ORIGINS = [
  'https://cryptocurrency-trading-dashboard-4935.lovable.app',
  'https://lovable.dev',
  'https://www.lovable.dev',
  'http://localhost:8080',
  'http://127.0.0.1:8080',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

// Previews do editor Lovable deste projeto (mesmos padrões de host usados em
// src/integrations/supabase/previewAuthStorage.ts). Só vale para o UUID deste
// projeto nas zonas de preview; outros projetos em *.lovable.app continuam
// bloqueados.
const LOVABLE_PROJECT_ID = '6a151d53-b1a6-4f3e-9635-8e3987d3dc9d';
const LOVABLE_PREVIEW_ZONE = /(^|\.)(lovableproject\.com|lovableproject-dev\.com|lovable\.app|gpt-eng\.com|gptengineer\.run)$/i;
const LOVABLE_PROJECT_HOST = new RegExp(
  `^(?:(?:id-preview(?:-[a-z0-9]+)?|project)--${LOVABLE_PROJECT_ID}(?:-dev)?|live--${LOVABLE_PROJECT_ID}(?:-thr[_-][a-z0-9]+)?|${LOVABLE_PROJECT_ID})(?=\\.)`,
  'i',
);

export function getAllowedOrigins(): string[] {
  let extra: string[] = [];
  try {
    extra = (Deno.env.get('ALLOWED_ORIGINS') || '')
      .split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
  } catch { /* Deno.env indisponível em teste */ }
  return [...new Set([...DEFAULT_ALLOWED_ORIGINS, ...extra])];
}

export function normalizeOrigin(origin: string | null | undefined): string | null {
  if (!origin) return null;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch { return null; }
}

export function isAllowedOriginValue(value: string | null | undefined): boolean {
  const origin = normalizeOrigin(value);
  if (!origin) return false;
  if (getAllowedOrigins().includes(origin)) return true;
  try {
    const u = new URL(origin);
    return u.protocol === 'https:'
      && LOVABLE_PREVIEW_ZONE.test(u.hostname)
      && LOVABLE_PROJECT_HOST.test(u.hostname);
  } catch { return false; }
}

export function isOriginAllowed(req: Request): boolean {
  const origin = req.headers.get('Origin');
  if (!origin) return true; // server-to-server
  return isAllowedOriginValue(origin);
}

export function corsHeadersFor(req: Request): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-api-key',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Vary': 'Origin',
  };
  const origin = req.headers.get('Origin');
  if (origin && isOriginAllowed(req)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

export type CorsGuard = { headers: Record<string, string>; response: Response | null };

/** Resolve CORS da requisição; devolve a resposta pronta para OPTIONS ou origem negada. */
export function guardCors(req: Request): CorsGuard {
  const headers = corsHeadersFor(req);
  if (req.method === 'OPTIONS') return { headers, response: new Response(null, { headers }) };
  if (!isOriginAllowed(req)) {
    return {
      headers,
      response: new Response(JSON.stringify({ success: false, error: 'Origem não permitida.' }), {
        status: 403, headers: { ...headers, 'Content-Type': 'application/json' },
      }),
    };
  }
  return { headers, response: null };
}

/**
 * Troca os cabeçalhos CORS de uma resposta vinda de módulo compartilhado
 * (ex.: `_shared/tradingChat.ts`, `_shared/researchAgent.ts`) pelos da
 * requisição atual; preserva status, corpo (inclusive streaming) e demais
 * cabeçalhos.
 */
export function applyCors(response: Response, headers: Record<string, string>): Response {
  const merged = new Headers(response.headers);
  merged.delete('Access-Control-Allow-Origin');
  merged.delete('Access-Control-Allow-Headers');
  merged.delete('Access-Control-Allow-Methods');
  merged.delete('Vary');
  for (const [k, v] of Object.entries(headers)) merged.set(k, v);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: merged,
  });
}
