// Verifica quem chama uma função: só administradores logados (não anônimos)
// ou chamadas internas com a chave de serviço. Nunca confia em userId do corpo.
import { createClient } from 'npm:@supabase/supabase-js@2.57.4';

// Comparação em tempo constante para o token interno (evita distinguir a
// chave de serviço por tempo de resposta). O tamanho é público.
function safeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const left = enc.encode(a);
  const right = enc.encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

export type CallerResult =
  | { ok: true; userId: string | null; internal: boolean }
  | { ok: false; response: Response };

export async function requireAdmin(req: Request, corsHeaders: Record<string, string>): Promise<CallerResult> {
  const deny = (status: number, error: string): CallerResult => ({
    ok: false,
    response: new Response(JSON.stringify({ success: false, error }), {
      status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    }),
  });
  const auth = req.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return deny(401, 'Não autenticado. Entre com uma conta de administrador.');
  const token = auth.slice(7).trim();
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (serviceKey && safeEqual(token, serviceKey)) return { ok: true, userId: null, internal: true };

  const svc = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey);
  const { data, error } = await svc.auth.getUser(token);
  const user = data?.user;
  if (error || !user || (user as { is_anonymous?: boolean }).is_anonymous) {
    return deny(401, 'Sessão inválida. Entre com uma conta de administrador.');
  }
  const { data: role } = await svc.from('user_roles').select('role').eq('user_id', user.id).eq('role', 'admin').maybeSingle();
  if (!role) return deny(403, 'Acesso restrito a administradores.');
  return { ok: true, userId: user.id, internal: false };
}
