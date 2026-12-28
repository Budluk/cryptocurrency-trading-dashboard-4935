import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

/**
 * Pergunta ao banco (RPC `has_role`, que só responde sobre o próprio usuário)
 * se a sessão atual é de administrador. O backend já responde 403 para
 * não-admin; isto serve para a interface mostrar o estado restrito de forma
 * amigável antes de qualquer chamada.
 *
 * `isAdmin` é `null` enquanto verifica, `true`/`false` depois.
 */
export function useIsAdmin(): { isAdmin: boolean | null; loading: boolean } {
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    const check = async (userId: string | null | undefined) => {
      if (!userId) {
        if (active) setIsAdmin(false);
        return;
      }
      try {
        const { data, error } = await supabase.rpc("has_role", { _user_id: userId, _role: "admin" });
        if (active) setIsAdmin(!error && data === true);
      } catch {
        if (active) setIsAdmin(false);
      }
    };
    void supabase.auth.getSession().then(({ data }) => check(data.session?.user?.id));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      void check(session?.user?.id);
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  return { isAdmin, loading: isAdmin === null };
}
