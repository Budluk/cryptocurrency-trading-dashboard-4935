// Testes puros da confirmação de ordens do chat. Rede/banco ficam de fora:
// o que se valida aqui é o token assinado, o casamento dos argumentos e os
// resumos exibidos ao usuário antes de ele autorizar.
import { describe, expect, test } from 'bun:test';
import type { ConfirmPayload } from './tradingChat.ts';

const KEY = 'chave-de-teste-nao-producao';
const USER = '11111111-1111-4111-8111-111111111111';
const NOW = 1_790_000_000_000;

(globalThis as unknown as { Deno: unknown }).Deno = {
  env: { get: (key: string) => (key === 'SUPABASE_SERVICE_ROLE_KEY' ? KEY : undefined) },
};

const {
  B3_REFUSAL,
  b3BridgeFreshness,
  b3ExecutionRefusal,
  b3PointValue,
  describeAction,
  fetchB3News,
  isB3LikeSymbol,
  isConsumedConfirmation,
  isExecutionTool,
  makeConfirmationToken,
  matchesConfirmation,
  parseRssItems,
  verifyConfirmationToken,
} = await import('./tradingChat.ts');

const payload = (over: Partial<ConfirmPayload> = {}): ConfirmPayload => ({
  tool: 'execute_order',
  args: { symbol: 'BTCUSDT', side: 'Buy', qty: 0.01, stopLoss: 99000, reason: 'pullback no VWAP' },
  u: USER,
  exp: NOW + 4 * 60 * 1000,
  id: 'abc-123',
  ...over,
});

describe('[tradingChat] confirmação assinada', () => {
  test('aceita um token emitido pelo próprio servidor', async () => {
    const p = payload();
    const token = await makeConfirmationToken(p, KEY);
    expect(await verifyConfirmationToken(token, USER, KEY, NOW)).toEqual(p);
  });

  test('rejeita assinatura alterada', async () => {
    const token = await makeConfirmationToken(payload(), KEY);
    const [body, sig] = token.split('.');
    const trocado = sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A');
    expect(await verifyConfirmationToken(`${body}.${trocado}`, USER, KEY, NOW)).toBeNull();
  });

  test('rejeita token expirado ou de outro usuário', async () => {
    const expirado = await makeConfirmationToken(payload({ exp: NOW - 1 }), KEY);
    expect(await verifyConfirmationToken(expirado, USER, KEY, NOW)).toBeNull();
    const alheio = await makeConfirmationToken(payload(), KEY);
    expect(await verifyConfirmationToken(alheio, 'outro-usuario', KEY, NOW)).toBeNull();
  });

  test('rejeita ferramenta que não executa ordem e tokens malformados', async () => {
    const leitura = await makeConfirmationToken(payload({ tool: 'get_balance' }), KEY);
    expect(await verifyConfirmationToken(leitura, USER, KEY, NOW)).toBeNull();
    expect(await verifyConfirmationToken('nao-e-token', USER, KEY, NOW)).toBeNull();
    expect(await verifyConfirmationToken(null, USER, KEY, NOW)).toBeNull();
  });
});

describe('[tradingChat] casamento dos argumentos', () => {
  test('só confirma a ação exata proposta', async () => {
    const p = payload();
    expect(matchesConfirmation(p, p.tool, { ...p.args })).toBe(true);
    expect(matchesConfirmation(p, p.tool, { ...p.args, qty: 1 })).toBe(false);
    expect(matchesConfirmation(p, 'execute_close', { ...p.args })).toBe(false);
    expect(matchesConfirmation(null, p.tool, { ...p.args })).toBe(false);
  });

  test('execução só é permitida nas três ferramentas de ordem', () => {
    expect(isExecutionTool('execute_order')).toBe(true);
    expect(isExecutionTool('execute_close')).toBe(true);
    expect(isExecutionTool('execute_set_stop')).toBe(true);
    expect(isExecutionTool('agent_record_result')).toBe(false);
    expect(isExecutionTool('get_balance')).toBe(false);
  });

  test('confirmação já executada ou cancelada não pode ser reutilizada', () => {
    expect(isConsumedConfirmation('executed')).toBe(true);
    expect(isConsumedConfirmation('cancelled')).toBe(true);
    expect(isConsumedConfirmation('pending')).toBe(false);
    expect(isConsumedConfirmation('failed')).toBe(false);
  });
});

describe('[tradingChat] resumo da ação proposta', () => {
  test('abertura usa alavancagem dentro da faixa permitida', () => {
    expect(describeAction('execute_order', {
      symbol: 'BTCUSDT', side: 'Buy', qty: 0.01, orderType: 'Market',
      leverage: 12, stopLoss: 99000, takeProfit: 101000,
    })).toBe('COMPRA 0.01 BTCUSDT Market 6x SL 99000 TP 101000');
  });

  test('fechamento e ajuste de stop', () => {
    expect(describeAction('execute_close', { symbol: 'ETHUSDT', side: 'Sell', qty: 2 }))
      .toBe('FECHAR 2 ETHUSDT (vendida)');
    expect(describeAction('execute_set_stop', { symbol: 'BTCUSDT', stopLoss: 99000, takeProfit: 101000 }))
      .toBe('AJUSTAR BTCUSDT SL 99000 TP 101000');
  });
});

describe('[tradingChat] B3 somente leitura e recusa de ordem real', () => {
  test('reconhece símbolos B3 atuais, vencidos e sufixados', () => {
    expect(isB3LikeSymbol('WING27')).toBe(true);
    expect(isB3LikeSymbol('wdof27')).toBe(true);
    expect(isB3LikeSymbol('WING27-1')).toBe(true);
    expect(isB3LikeSymbol('WINZ25')).toBe(true);
    expect(isB3LikeSymbol('BTCUSDT')).toBe(false);
    expect(isB3LikeSymbol('WIN')).toBe(false);
    expect(isB3LikeSymbol('WDOUSD')).toBe(false);
    expect(isB3LikeSymbol(null)).toBe(false);
  });

  test('recusa execute_* para B3 em qualquer modo e nunca para cripto', () => {
    for (const tool of ['execute_order', 'execute_close', 'execute_set_stop']) {
      expect(b3ExecutionRefusal(tool, { symbol: 'WING27' })).toBe(B3_REFUSAL);
      expect(b3ExecutionRefusal(tool, { symbol: 'WDOF27' })).toBe(B3_REFUSAL);
      expect(b3ExecutionRefusal(tool, { symbol: 'BTCUSDT' })).toBeNull();
    }
    expect(b3ExecutionRefusal('execute_order', { symbol: 'X', exchange: 'B3' })).toBe(B3_REFUSAL);
    expect(b3ExecutionRefusal('get_balance', { symbol: 'WING27' })).toBeNull();
    expect(b3ExecutionRefusal('get_b3_market', { symbol: 'WING27' })).toBeNull();
    expect(B3_REFUSAL).toContain('RECUSADO');
    expect(B3_REFUSAL).toContain('ProfitDLL');
  });

  test('valor do ponto e frescor do bridge', () => {
    expect(b3PointValue('WING27')).toBe(0.2);
    expect(b3PointValue('WDOF27')).toBe(10);
    expect(b3PointValue('BTCUSDT')).toBeNull();
    const now = Date.parse('2026-12-22T12:00:00Z');
    expect(b3BridgeFreshness('2026-12-22T11:59:30Z', now)).toEqual({ bridgeActive: true, ageSeconds: 30 });
    expect(b3BridgeFreshness('2026-12-22T11:58:00Z', now)).toEqual({ bridgeActive: false, ageSeconds: 120 });
    expect(b3BridgeFreshness(null, now)).toEqual({ bridgeActive: false, ageSeconds: null });
    expect(b3BridgeFreshness('2026-12-22T12:00:30Z', now).ageSeconds).toBe(0);
  });

  test('lê RSS, filtra notícias de mercado, deduplica e ordena por data', async () => {
    const xml = `<?xml version="1.0"?><rss><channel>
      <item><title>Ibovespa cai 0,86% com Vale e bancos; dólar fica estável</title><link>https://fonte.test/a</link><pubDate>Tue, 22 Dec 2026 18:41:00 GMT</pubDate><description><![CDATA[<p>Resumo A</p>]]></description></item>
      <item><title>Receita de bolo de cenoura</title><link>https://fonte.test/bolo</link><pubDate>Tue, 22 Dec 2026 19:30:00 GMT</pubDate><description>Mercado e bolsa: fora do tema</description></item>
      <item><title>Ibovespa cai 0,86% com Vale e bancos; dólar fica estável</title><link>https://fonte.test/a-dup</link><pubDate>Tue, 22 Dec 2026 18:41:00 GMT</pubDate></item>
      <item><title>IPCA-15 de dezembro deve acelerar e juros futuros sobem</title><link>https://redir.fonte.test/rss/*https://fonte.test/b</link><pubDate>Tue, 22 Dec 2026 20:00:00 GMT</pubDate><description>&lt;p&gt;Mercado espera inflação &lt;a href=&quot;https://x.test&quot;&gt;maior&lt;/a&gt;&lt;/p&gt;</description></item>
      <item><title>Link malicioso</title><link>javascript:alert(1)</link></item>
    </channel></rss>`;
    const parsed = parseRssItems(xml, 'InfoMoney');
    expect(parsed.length).toBe(4);
    expect(parsed[0].summary).toBe('Resumo A');
    expect(parsed[3].url).toBe('https://fonte.test/b');
    expect(parsed[3].summary).toBe('Mercado espera inflação maior');
    expect(parseRssItems('<feed><entry><title>Dólar sobe com PCE</title><link rel="alternate" href="https://fonte.test/atom"/><published>2026-12-22T21:00:00Z</published></entry></feed>', 'Atom'))
      .toEqual([{ title: 'Dólar sobe com PCE', url: 'https://fonte.test/atom', source: 'Atom', publishedAt: '2026-12-22T21:00:00.000Z', summary: '' }]);

    const fetcher = async (url: unknown) => {
      if (String(url).includes('infomoney.com.br')) return new Response(xml, { status: 200 });
      if (String(url).includes('g1.globo.com')) return new Response('indisponível', { status: 503 });
      return new Response('', { status: 200 });
    };
    const r = await fetchB3News({ limit: 10, fetcher: fetcher as typeof fetch });
    expect(r.sources).toContain('InfoMoney');
    expect(r.sources).not.toContain('G1 Economia');
    expect(r.items.length).toBe(2);
    expect(r.items[0].title).toContain('IPCA-15');
    expect(r.items[1].url).toBe('https://fonte.test/a');
    expect(r.items[1].summary).toBe('Resumo A');
    expect(r.items.every((item) => item.url.startsWith('https://'))).toBe(true);

    const latin1 = '<?xml version="1.0" encoding="ISO-8859-1"?><rss><channel><item><title>Petrobras descumpre política de preços</title><link>https://fonte.test/petro</link><pubDate>Tue, 22 Dec 2026 22:00:00 GMT</pubDate></item></channel></rss>';
    const latin1Bytes = Uint8Array.from([...latin1].map((c) => c.charCodeAt(0)));
    const fetcher2 = async (url: unknown) => (String(url).includes('folha')
      ? new Response(latin1Bytes, { status: 200, headers: { 'Content-Type': 'text/xml' } })
      : new Response('', { status: 200 }));
    const r2 = await fetchB3News({ limit: 5, fetcher: fetcher2 as typeof fetch });
    expect(r2.items[0]?.title).toBe('Petrobras descumpre política de preços');
  });
});
