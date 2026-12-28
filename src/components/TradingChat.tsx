import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { BookOpen, Bot, FileText, FlaskConical, Loader2, MessageSquare, Paperclip, Send, ShieldAlert, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { filesToAttachments, isResearchMessage, MAX_CHAT_FILES, type ChatAttachment } from "@/lib/chatAttachments";
import { TradeLiveChart } from "@/components/TradeLiveChart";
import { findActiveTrade, type TradeChatMessage, type TradeProposal } from "@/lib/activeTrade";
import { useIsAdmin } from "@/hooks/useIsAdmin";

type Ficha = Record<string, unknown> & { titulo?: string };
type Proposal = TradeProposal;
type Msg = TradeChatMessage & {
  role: "user" | "assistant";
  research?: boolean;
  ficha?: Ficha | null;
};

const STATUS: Record<string, string> = { pending: "Aguardando", executed: "Executada", simulated: "Simulação", cancelled: "Cancelada", failed: "Falhou" };

async function invokeFunction(name: string, body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    const ctx = error as { context?: { json?: () => Promise<{ error?: string }> } };
    try { msg = (await ctx.context?.json?.())?.error || msg; } catch { /* mantém mensagem original */ }
    throw new Error(msg);
  }
  return data;
}

const callTrading = (body: Record<string, unknown>) => invokeFunction("bybit-trading", body);
const callResearch = (body: Record<string, unknown>) => invokeFunction("ai-market-analysis", body);

const SUGGESTIONS = [
  { label: "Analisar repositório do projeto", value: "Leia https://github.com/Budluk/cryptocurrency-trading-dashboard-4935 e sugira melhorias no robô", research: false },
  { label: "Ler arquivo do repositório", value: "Explique este código: https://github.com/Budluk/cryptocurrency-trading-dashboard-4935/blob/main/src/components/MultiAssetTrader.tsx", research: false },
  { label: "Resumir vídeo", value: "Leia este vídeo e extraia a estratégia: ", research: false },
  { label: "Pesquisar com fontes", value: "Pesquise estratégias de scalping para BTC com fontes recentes", research: true },
];

export function TradingChat() {
  const [open, setOpen] = useState(false);
  const { isAdmin } = useIsAdmin();
  const restricted = isAdmin === false;
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const activeTrade = useMemo(() => findActiveTrade(msgs), [msgs]);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<ChatAttachment[]>([]);
  const [forceResearch, setForceResearch] = useState(false);
  const [dryRun, setDryRun] = useState(false);
  const [busy, setBusy] = useState(false);
  const [diagnosticBusy, setDiagnosticBusy] = useState(false);
  const [diagnostic, setDiagnostic] = useState<{ success: boolean; provider: string | null; fallback: boolean; durationMs: number; checkedAt: string; attempts: { provider: string; outcome: string; status?: number }[] } | null>(null);
  const [diagnosticError, setDiagnosticError] = useState(false);
  const [chatUnavailable, setChatUnavailable] = useState(false);
  const testAI = async () => {
    setDiagnosticBusy(true); setDiagnosticError(false); setDiagnostic(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Sessão necessária');
      setDiagnostic(await callResearch({ action: 'research_ai_diagnostic' }));
    } catch { setDiagnosticError(true); }
    finally { setDiagnosticBusy(false); }
  };
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = async () => {
    if (isAdmin !== true) return;
    try { const d = await callTrading({ action: "chat_history" }); setMsgs((d?.messages as Msg[]) || []); }
    catch { setChatUnavailable(true); }
  };

  useEffect(() => {
    if (open && isAdmin === true) {
      load();
      setTimeout(() => inputRef.current?.focus(), 100);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isAdmin]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs, busy]);

  const pickFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!picked.length) return;
    try {
      const parsed = await filesToAttachments(picked);
      setFiles((prev) => [...prev.filter((f) => !parsed.some((p) => p.name === f.name)), ...parsed].slice(0, MAX_CHAT_FILES));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const clearPending = () => setMsgs((m) => m.map((x) => (
    x.proposal?.token ? { ...x, proposal: { ...x.proposal, token: undefined } } : x
  )));

  const send = async () => {
    const t = text.trim();
    if ((!t && !files.length) || busy || isAdmin !== true) return;
    const attachments = [...files];
    const researching = forceResearch || isResearchMessage(t, attachments);
    const userContent = `${t || "Analise os arquivos anexados."}${attachments.length ? `\n📎 ${attachments.map((a) => a.name).join(", ")}` : ""}`;
    const userMsgId = `tmp-${Date.now()}`;
    setText("");
    setFiles([]);
    setForceResearch(false);
    clearPending();
    setMsgs((m) => [...m, { id: userMsgId, role: "user", content: userContent, research: researching }]);
    setBusy(true);
    setChatUnavailable(false);
    let simulated = false;
    try {
      if (researching) {
        const data = await callResearch({
          action: "research",
          message: t || "Analise os arquivos anexados.",
          attachments,
          history: msgs.slice(-10).map(({ role, content }) => ({ role, content })),
          persist_chat: true,
        }) as { reply?: string; ficha?: Ficha | null };
        setMsgs((m) => [...m, {
          id: `r-${Date.now()}`,
          role: "assistant",
          content: String(data?.reply ?? "Sem resposta."),
          research: true,
          ficha: data?.ficha ?? null,
        }]);
      } else {
        const data = await callTrading({ action: "chat_send", message: t, dry_run: dryRun }) as {
          reply?: string;
          simulated?: { summary: string; tool?: string; args?: Record<string, unknown> }[];
        };
        if (dryRun) {
          simulated = true;
          const actions = data?.simulated ?? [];
          const plans = actions.map((a) => a.summary);
          const opening = actions.find((a) => a.tool === "execute_order" && a.args?.symbol);
          setMsgs((m) => [...m, {
            id: `s-${Date.now()}`,
            role: "assistant",
            content: `${String(data?.reply ?? "Sem resposta.")}${plans.length ? `\n\nSimulação: ${plans.join("; ")}` : ""}`,
            simulated: true,
            proposal: opening ? { summary: opening.summary, tool: opening.tool, args: opening.args } : null,
            proposal_status: opening ? "simulated" : null,
          }]);
        }
      }
    } catch {
      setMsgs((m) => m.filter((msg) => msg.id !== userMsgId));
      setText(t);
      setFiles(attachments);
      setChatUnavailable(true);
      toast.error('O assistente não respondeu. Sua mensagem foi preservada; tente novamente.');
    } finally {
      // Na simulação nada foi gravado: manter as mensagens locais e não recarregar.
      if (!simulated) await load();
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  const confirmAction = async (p: Proposal) => {
    if (!p.token || busy) return;
    setBusy(true);
    try {
      await callTrading({ action: "chat_send", message: `Confirmar: ${p.summary}`, confirmation: p.token });
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  const cancelAction = async (p: Proposal) => {
    if (busy) return;
    setBusy(true);
    try { await callTrading({ action: "chat_cancel", token: p.token }); }
    catch (e) { toast.error((e as Error).message); }
    await load();
    setBusy(false);
  };

  const [api, setApi] = useState<{ ok: boolean; problem?: string; warning?: string | null; daysLeft?: number | null } | null>(null);
  useEffect(() => {
    // Só consulta o status para administrador: não-admin recebe 403 do backend.
    if (isAdmin !== true) { setApi(null); return; }
    callTrading({ action: "chat_api_status" }).then(setApi).catch(() => {});
    const timer = setInterval(() => callTrading({ action: "chat_api_status" }).then(setApi).catch(() => {}), 30 * 60 * 1000);
    return () => clearInterval(timer);
  }, [isAdmin]);
  const apiAlert = isAdmin === true && api && (!api.ok ? `Chave da Bybit com problema: ${api.problem}` : api.warning);

  const clear = async () => {
    if (!confirm("Apagar todo o histórico do chat?")) return;
    try { await callTrading({ action: "chat_clear" }); setMsgs([]); } catch (e) { toast.error((e as Error).message); }
  };

  return (
    <>
      <Button onClick={() => setOpen(true)} size="lg" aria-label="Abrir chat de trading"
        className="fixed bottom-5 right-5 z-50 h-14 w-14 rounded-full border border-primary/40 bg-[linear-gradient(135deg,hsl(var(--primary))_0%,hsl(184_75%_42%)_100%)] p-0 text-primary-foreground shadow-[0_18px_40px_-12px_hsl(var(--primary)/0.75)] ring-4 ring-primary/15 hover:scale-105 hover:brightness-110 active:scale-95">
        <MessageSquare className="h-6 w-6" />
        {apiAlert && <span className="absolute right-0.5 top-0.5 h-3.5 w-3.5 rounded-full border-2 border-card bg-destructive" />}
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="flex w-full flex-col gap-0 border-border/70 bg-card/95 p-0 backdrop-blur-xl sm:max-w-md">
          <SheetHeader className="flex-row items-center justify-between space-y-0 border-b border-border/60 bg-background/30 px-4 py-3.5">
            <SheetTitle className="flex items-center gap-2.5 text-base font-semibold">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20" aria-hidden="true">
                <Bot className="h-5 w-5" />
              </span>
              Assistente de Trading
            </SheetTitle>
            {isAdmin === true && (
              <Button variant="ghost" size="icon" onClick={clear} aria-label="Limpar histórico" className="mr-6 text-muted-foreground hover:text-destructive"><Trash2 className="h-4 w-4" /></Button>
            )}
          </SheetHeader>
          {isAdmin === null ? (
            <div role="status" className="flex flex-1 items-center justify-center gap-2 px-6 py-10 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Verificando acesso…
            </div>
          ) : restricted ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
              <span className="grid h-12 w-12 place-items-center rounded-full bg-warning/10 text-warning ring-1 ring-warning/30" aria-hidden="true">
                <ShieldAlert className="h-6 w-6" />
              </span>
              <p className="text-sm font-medium">Restrito a administradores</p>
              <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
                O assistente de trading usa credenciais e ferramentas de negociação. Entre com uma conta de administrador para usar o chat.
              </p>
            </div>
          ) : (
            <>
          <div className="mx-4 mt-3 space-y-2">
            <Button variant="outline" size="sm" onClick={testAI} disabled={diagnosticBusy || busy}>
              {diagnosticBusy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FlaskConical className="mr-2 h-4 w-4" />}Testar conexão da IA
            </Button>
            {diagnosticError && <p role="alert" className="text-xs text-destructive">Teste indisponível. Entre na sua conta e confira a conexão antes de tentar novamente.</p>}
            {chatUnavailable && <p role="alert" className="text-xs text-warning">Chat indisponível. Confira sua conexão e entre na sua conta; use o teste da IA para verificar os provedores.</p>}
            {diagnostic && <div role="status" className="space-y-1 text-xs text-muted-foreground">
              <p className={diagnostic.success ? 'text-success' : 'text-destructive'}>{diagnostic.success ? `Respondeu: ${diagnostic.provider === 'freellmapi' ? 'FreeLLMAPI' : diagnostic.provider === 'groq' ? 'Groq' : 'OpenAI'}${diagnostic.fallback ? ' (fallback)' : ' (sem fallback)'}` : 'Nenhum dos provedores respondeu.'}</p>
              <p>{diagnostic.attempts.map(a => `${a.provider}: ${a.outcome === 'success' ? 'respondeu' : a.outcome === 'http_error' ? `HTTP ${a.status}` : a.outcome === 'network_error' ? 'falha de conexão' : a.outcome === 'rate_limited' ? 'limite temporário' : 'temporariamente suspenso'}`).join(' · ')}</p>
              <p>{new Date(diagnostic.checkedAt).toLocaleTimeString('pt-BR')} · {(diagnostic.durationMs / 1000).toFixed(1)} s</p>
              {diagnostic.attempts.some(a => a.provider === 'freellmapi' && a.outcome !== 'success') && <p className="text-warning">FreeLLMAPI indisponível neste teste. Confira se o computador e o túnel estão ligados e se o endereço salvo continua válido.</p>}
            </div>}
          </div>
          {apiAlert && <div className="mx-4 mt-3 rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">{apiAlert}</div>}
          {dryRun && <div className="mx-4 mt-3 rounded-lg border border-primary/50 bg-primary/10 px-3 py-2 text-xs text-primary">Modo simulação: nenhuma ordem será enviada e nada será salvo.</div>}
          <ScrollArea className="flex-1 px-4">
            <div className="py-4 space-y-3">
              {msgs.length === 0 && !busy && (
                <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border/80 bg-background/30 px-4 py-7 text-center">
                  <span className="grid h-11 w-11 place-items-center rounded-full bg-primary/10 text-primary ring-1 ring-primary/20" aria-hidden="true">
                    <MessageSquare className="h-5 w-5" />
                  </span>
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    Pergunte sobre posições ou estratégia. Cole um link do GitHub, um vídeo do YouTube, um artigo ou anexe arquivos de texto/código: eu leio antes de responder e cito as fontes. Nesse modo de pesquisa nenhuma ordem é executada. No chat normal, toda ordem exige sua confirmação, stop obrigatório (máx. 0,5%) e alavancagem até 8x. Ative o modo simulação para testar sem executar nem salvar.
                  </p>
                </div>
              )}
              {msgs.map((m) => (
                <div key={m.id} className={m.role === "user" ? "flex justify-end" : ""}>
                  {m.role === "user" ? (
                    <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-primary text-primary-foreground px-3 py-2 text-sm whitespace-pre-wrap">{m.content}</div>
                  ) : m.proposal ? (
                    <div className="rounded-xl border border-primary/40 bg-card/60 p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-sm">{m.proposal.summary}</span>
                        <Badge variant={m.proposal_status === "executed" ? "default" : "secondary"}>{STATUS[m.proposal_status || "pending"]}</Badge>
                      </div>
                      {m.content && <p className="text-xs text-muted-foreground">{m.content}</p>}
                      {activeTrade?.id === m.id && (
                        <TradeLiveChart
                          symbol={activeTrade.symbol}
                          side={activeTrade.side}
                          entry={activeTrade.entry}
                          entryEstimated={activeTrade.entryEstimated}
                          stopLoss={activeTrade.stopLoss}
                          takeProfit={activeTrade.takeProfit}
                          qty={activeTrade.qty}
                          leverage={activeTrade.leverage}
                          simulated={activeTrade.simulated}
                        />
                      )}
                      {m.proposal.token && m.proposal_status === "pending" && !dryRun && (
                        <div className="flex gap-2 pt-1">
                          <Button size="sm" disabled={busy} onClick={() => confirmAction(m.proposal as Proposal)}>Confirmar</Button>
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => cancelAction(m.proposal as Proposal)}>Cancelar</Button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="max-w-[95%] space-y-2">
                      {m.research && <Badge variant="secondary" className="gap-1"><BookOpen className="h-3 w-3" /> Pesquisa</Badge>}
                      {m.simulated && <Badge variant="outline" className="gap-1"><FlaskConical className="h-3 w-3" /> Simulação</Badge>}
                      <div className="text-sm whitespace-pre-wrap text-foreground">{m.content}</div>
                      {m.ficha && (
                        <details className="rounded-lg border border-border/60 bg-card/40 p-2 text-xs">
                          <summary className="cursor-pointer text-muted-foreground">
                            Ver ficha estruturada: {String(m.ficha.titulo ?? "Estratégia sem título")}
                          </summary>
                          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap text-[11px]">{JSON.stringify(m.ficha, null, 2)}</pre>
                        </details>
                      )}
                    </div>
                  )}
                </div>
              ))}
              {busy && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> {dryRun ? "Simulando e analisando..." : "Lendo fontes e analisando..."}</div>}
              <div ref={endRef} />
            </div>
          </ScrollArea>
          <div className="flex gap-2 overflow-x-auto px-3 py-2 border-t border-border/50">
            {SUGGESTIONS.map((s) => (
              <button key={s.label} type="button" disabled={busy}
                onClick={() => { setText(s.value); setForceResearch(s.research); inputRef.current?.focus(); }}
                className="shrink-0 rounded-full border border-border/80 bg-card/70 px-3 py-1.5 text-xs text-muted-foreground hover:border-primary/50 hover:bg-primary/5 hover:text-foreground disabled:opacity-50">
                {s.label}
              </button>
            ))}
          </div>
          {files.length > 0 && (
            <div className="flex flex-wrap gap-2 px-3 py-2 border-t border-border/50">
              {files.map((f, i) => (
                <span key={`${f.name}-${i}`} className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-1 text-xs">
                  <FileText className="h-3 w-3" /> {f.name}
                  <button type="button" onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))} aria-label={`Remover ${f.name}`}>
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2 border-t border-border/60 bg-background/30 p-3">
            <input ref={fileRef} type="file" multiple hidden
              accept=".txt,.md,.markdown,.ts,.tsx,.js,.jsx,.json,.py,.sql,.csv,.log,.yml,.yaml,.toml,.pine,.html,.css,.env"
              onChange={pickFiles} />
            <Button variant={forceResearch ? "default" : "ghost"} size="icon" onClick={() => setForceResearch((v) => !v)}
              disabled={busy} aria-label="Alternar modo pesquisa" title="Modo pesquisa: lê fontes sem executar ordens">
              <BookOpen className="h-4 w-4" />
            </Button>
            <Button variant={dryRun ? "default" : "ghost"} size="icon"
              onClick={() => { setDryRun((v) => !v); clearPending(); }}
              disabled={busy} aria-label="Alternar modo simulação" title="Modo simulação: nada é executado nem salvo">
              <FlaskConical className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" onClick={() => fileRef.current?.click()} disabled={busy}
              aria-label="Anexar arquivos de texto/código" title="Anexar até 5 arquivos de texto/código">
              <Paperclip className="h-4 w-4" />
            </Button>
            <Textarea ref={inputRef} value={text} onChange={(e) => setText(e.target.value)} rows={2}
              placeholder="Pergunte, cole um link do GitHub/YouTube ou anexe arquivos..."
              className="resize-none min-h-[44px]"
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
            <Button size="icon" onClick={send} disabled={busy || (!text.trim() && !files.length)} aria-label="Enviar" className="h-11 w-11 shrink-0">
              <Send className="h-4 w-4" />
            </Button>
          </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
