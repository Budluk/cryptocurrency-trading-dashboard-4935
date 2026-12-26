import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Activity } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const Auth = () => {
  const { toast } = useToast();
  const navigate = useNavigate();

  // Já logado com conta real: vai direto para o painel.
  useEffect(() => {
    const go = (u: { is_anonymous?: boolean } | null | undefined) => {
      if (u && !u.is_anonymous) navigate("/", { replace: true });
    };
    supabase.auth.getSession().then(({ data }) => go(data.session?.user));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => go(session?.user));
    return () => sub.subscription.unsubscribe();
  }, [navigate]);

  const [mode, setMode] = useState<"signin" | "signup" | "reset">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const isValid = useMemo(() => {
    if (mode === "reset") {
      return email.trim().length > 3;
    }
    return email.trim().length > 3 && password.length >= 6;
  }, [email, password, mode]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    // O botão fica sempre habilitado para não travar com preenchimento
    // automático do navegador (que nem sempre dispara onChange).
    if (!isValid) {
      setFormError(
        mode === "reset"
          ? "Digite seu e-mail para receber o link."
          : "Informe e-mail e senha (mínimo 6 caracteres).",
      );
      return;
    }

    setFormError(null);
    setIsSubmitting(true);
    try {
      if (mode === "signin") {
        const { error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });

        if (error) throw error;

        toast({
          title: "Conectado",
          description: "Sessão iniciada com sucesso.",
        });
        navigate("/", { replace: true });
      } else if (mode === "signup") {
        const { error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            emailRedirectTo: window.location.origin,
          },
        });

        if (error) throw error;

        toast({
          title: "Conta criada",
          description:
            "Se a confirmação por e-mail estiver ativa, verifique sua caixa de entrada para confirmar a conta.",
        });
      } else if (mode === "reset") {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: `${window.location.origin}/reset-password`,
        });

        if (error) throw error;

        toast({
          title: "E-mail enviado",
          description: "Verifique sua caixa de entrada para redefinir a senha.",
        });
        setMode("signin");
      }
    } catch (err) {
      const message =
        err !== null && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
          ? err.message
          : undefined;
      const friendly =
        message === "Invalid login credentials" ? "E-mail ou senha incorretos. Se esqueceu a senha, use \"Esqueci minha senha\"."
        : message === "User already registered" ? "Este e-mail já tem conta. Use a aba Entrar com sua senha."
        : message === "Email not confirmed" ? "Confirme seu e-mail pelo link enviado antes de entrar."
        : message;
      toast({
        title: "Erro",
        description: friendly ?? "Não foi possível processar.",
        variant: "destructive",
      });
      setFormError(friendly ?? "Não foi possível processar.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="trading-workspace relative isolate flex min-h-screen items-center justify-center overflow-hidden px-4 py-10">
      <div
        className="pointer-events-none absolute left-1/2 top-[-9rem] z-0 h-80 w-[36rem] max-w-[140vw] -translate-x-1/2 rounded-full bg-primary/15 blur-3xl"
        aria-hidden="true"
      />
      <main className="relative z-10 w-full max-w-md">
        <div className="mb-6 flex flex-col items-center text-center">
          <span
            className="relative grid h-12 w-12 place-items-center overflow-hidden rounded-2xl bg-gradient-to-br from-primary/25 via-primary/10 to-accent/10 shadow-[0_16px_40px_-18px_hsl(var(--primary)/0.9)] ring-1 ring-primary/30"
            aria-hidden="true"
          >
            <span className="absolute inset-x-2 top-0 h-px bg-gradient-to-r from-transparent via-primary/70 to-transparent" />
            <Activity className="h-6 w-6 text-primary" />
          </span>
          <p className="mt-3 text-xl font-semibold tracking-tight">AI Trading</p>
          <p className="text-xs text-muted-foreground">Painel operacional · Bybit · B3 (paper)</p>
        </div>

        <Card className="border-border/80 bg-card/85 shadow-[0_32px_80px_-32px_hsl(0_0%_0%/0.95)] backdrop-blur-xl">
          <CardHeader className="space-y-1.5 pb-5">
            <CardTitle className="text-2xl tracking-tight">
              {mode === "reset" ? "Recuperar senha" : "Acesso necessário"}
            </CardTitle>
            <CardDescription>
              {mode === "reset"
                ? "Digite seu e-mail para receber o link de recuperação."
                : "Para conectar e operar na conta real (Bybit), você precisa entrar com uma conta."}
            </CardDescription>
          </CardHeader>

          <CardContent>
            {formError ? (
              <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {formError}
              </p>
            ) : null}

            {mode === "reset" ? (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="reset-email">E-mail</Label>
                  <Input
                    id="reset-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="voce@exemplo.com"
                    required
                  />
                </div>

                <Button type="submit" className="w-full" disabled={!isValid || isSubmitting}>
                  {isSubmitting ? "Enviando..." : "Enviar link de recuperação"}
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  className="w-full"
                  onClick={() => setMode("signin")}
                >
                  Voltar para login
                </Button>
              </form>
            ) : (
              <Tabs
                value={mode}
                onValueChange={(v) => {
                  setMode(v as "signin" | "signup");
                  setFormError(null);
                }}
                className="w-full"
              >
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger value="signin" className="data-[state=active]:text-primary">Entrar</TabsTrigger>
                  <TabsTrigger value="signup" className="data-[state=active]:text-primary">Criar conta</TabsTrigger>
                </TabsList>

                <TabsContent value="signin" className="mt-4">
                  <form onSubmit={handleSubmit} className="space-y-4">
                    <div className="space-y-2">
                      <Label htmlFor="email">E-mail</Label>
                      <Input
                        id="email"
                        type="email"
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="voce@exemplo.com"
                        required
                      />
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="password">Senha</Label>
                      <Input
                        id="password"
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Mínimo 6 caracteres"
                        required
                      />
                    </div>

                    <Button type="submit" size="lg" className="w-full font-semibold" disabled={isSubmitting}>
                      {isSubmitting ? "Entrando..." : "Entrar"}
                    </Button>

                    <Button
                      type="button"
                      variant="link"
                      className="w-full text-sm text-muted-foreground hover:text-primary"
                      onClick={() => setMode("reset")}
                    >
                      Esqueci minha senha
                    </Button>
                  </form>
                </TabsContent>

                <TabsContent value="signup" className="mt-4">
                  <form onSubmit={handleSubmit} className="space-y-4">
                    <div className="space-y-2">
                      <Label htmlFor="email2">E-mail</Label>
                      <Input
                        id="email2"
                        type="email"
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="voce@exemplo.com"
                        required
                      />
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="password2">Senha</Label>
                      <Input
                        id="password2"
                        type="password"
                        autoComplete="new-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Crie uma senha (mín. 6 caracteres)"
                        required
                      />
                    </div>

                    <Button type="submit" size="lg" className="w-full font-semibold" disabled={isSubmitting}>
                      {isSubmitting ? "Criando..." : "Criar conta"}
                    </Button>
                  </form>
                </TabsContent>
              </Tabs>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
};

export default Auth;
