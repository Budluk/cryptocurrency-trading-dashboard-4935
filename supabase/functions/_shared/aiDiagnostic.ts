import { aiFetch, type RouterAttempt } from './aiRouter.ts';

/** Request-local diagnostic: no user prompt, model response, URL, or credential returned. */
export async function runAiDiagnostic() {
  const attempts: RouterAttempt[] = [];
  const started = Date.now();
  let replied = false;
  try {
    const response = await aiFetch({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // 64 tokens: alguns modelos de raciocínio (ex.: gpt-oss no Groq) gastam
      // os primeiros tokens no raciocínio e devolveriam conteúdo vazio com 16.
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Responda apenas OK.' }], max_tokens: 64, stream: false }),
    }, { skipGateway: true, providerTimeoutMs: 8_000, onAttempt: attempt => attempts.push(attempt) });
    if (response.ok) {
      const data = await response.json();
      replied = typeof data?.choices?.[0]?.message?.content === 'string' && data.choices[0].message.content.trim().length > 0;
    } else { await response.body?.cancel(); }
  } catch { /* Never expose upstream error messages or content. */ }
  const selected = [...attempts].reverse().find(a => a.outcome === 'success')?.provider ?? null;
  return {
    success: replied,
    provider: replied ? selected : null,
    fallback: replied && selected !== 'freellmapi',
    attempts,
    durationMs: Date.now() - started,
    checkedAt: new Date().toISOString(),
  };
}
