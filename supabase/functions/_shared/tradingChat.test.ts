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
  b3ActiveContract,
  b3AdverseFill,
  b3BacktestEntries,
  b3BridgeFreshness,
  b3BridgeMonitor,
  b3ExecutionRefusal,
  b3HolidayEve,
  b3NetTradeResult,
  b3PaperEntryCheck,
  b3PaperReportRows,
  b3PaperTimeGate,
  b3PointValue,
  b3SessionOpen,
  describeAction,
  fetchB3News,
  handleTradingChat,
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

  test('aceita confirmação assinada para encerrar simulação paper B3', async () => {
    const p = payload({ tool: 'close_b3_paper_trade', args: { symbol: 'WING27', exit_price: 169000 } });
    const token = await makeConfirmationToken(p, KEY);
    expect(await verifyConfirmationToken(token, USER, KEY, NOW)).toEqual(p);
    expect(describeAction('close_b3_paper_trade', { symbol: 'WING27', exit_price: 169000 }))
      .toBe('ENCERRAR SIMULAÇÃO PAPER WING27 a 169000 (sem ordem real)');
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

  test('monitora o bridge: ativo, atrasado e offline com alerta após 2 min', () => {
    const now = Date.parse('2026-12-22T12:00:00Z');
    expect(b3BridgeMonitor('2026-12-22T11:59:30Z', now)).toEqual({ status: 'ativo', ageSeconds: 30, alert: false });
    expect(b3BridgeMonitor('2026-12-22T11:58:00Z', now)).toEqual({ status: 'atrasado', ageSeconds: 120, alert: false });
    expect(b3BridgeMonitor('2026-12-22T11:57:00Z', now)).toEqual({ status: 'offline', ageSeconds: 180, alert: true });
    expect(b3BridgeMonitor(null, now)).toEqual({ status: 'offline', ageSeconds: null, alert: true });
  });

  test('travas extras: véspera de feriado, primeiros/últimos 5 min e baixa liquidez', () => {
    expect(b3HolidayEve('2026-12-23')).toBe(true);  // véspera de 24/12
    expect(b3HolidayEve('2026-12-30')).toBe(true);  // véspera de 31/12
    expect(b3HolidayEve('2026-12-22')).toBe(false);
    expect(b3HolidayEve('2026-12-24')).toBe(false); // feriado, não véspera
    expect(b3HolidayEve('2026-12-04')).toBe(false); // sexta normal
    expect(b3PaperTimeGate(new Date('2026-12-22T12:02:00Z'))).toContain('Primeiros 5 minutos'); // 09:02 BRT
    expect(b3PaperTimeGate(new Date('2026-12-22T12:06:00Z'))).toBeNull(); // 09:06 BRT
    expect(b3PaperTimeGate(new Date('2026-12-22T20:48:00Z'))).toContain('Últimos 5 minutos'); // 17:48 BRT
    expect(b3PaperTimeGate(new Date('2026-12-22T20:44:00Z'))).toBeNull(); // 17:44 BRT
    expect(b3PaperTimeGate(new Date('2026-12-22T13:30:00Z'))).toContain('Horário bloqueado'); // 10:30 BRT
    expect(b3PaperTimeGate(new Date('2026-12-23T14:00:00Z'))).toContain('Véspera de feriado');
    expect(b3PaperTimeGate(new Date('2026-12-22T21:00:00Z'))).toContain('Pregão fechado');
  });

  test('custos do chat: slippage de 1 tick, emolumentos B3 e IR 20%', () => {
    expect(b3AdverseFill('WIN', 'BUY', 169000, 'entry')).toBe(169005);
    expect(b3AdverseFill('WDO', 'SELL', 5400, 'exit')).toBe(5400.5);
    // Compra WIN 169.000, saída 169.200 → fill 169.195 = +195 pts = R$ 39; emol. 0,50; IR 7,70; líquido 30,80.
    expect(b3NetTradeResult('WIN', 'BUY', 169000, 169200, 1, 0.2)).toEqual({
      exitFillPrice: 169195, pontos: 195, brutoBrl: 39, emolumentosBrl: 0.5, irBrl: 7.7, liquidoBrl: 30.8,
    });
    // Venda WDO 5.400 → stop 5.405: fill 5.405,5 = −5,5 pts = −R$ 55; emol. 0,40; sem IR; líquido −55,40.
    expect(b3NetTradeResult('WDO', 'SELL', 5400, 5405, 1, 10)).toEqual({
      exitFillPrice: 5405.5, pontos: -5.5, brutoBrl: -55, emolumentosBrl: 0.4, irBrl: 0, liquidoBrl: -55.4,
    });
  });

  test('relatório do paper: curva, grupos, filtros, expectância, profit factor e drawdown', () => {
    const rows = [
      { id: 'a', asset: 'WIN', symbol: 'WING27', side: 'BUY', contracts: 1, entry_price: 169000, exit_price: 169200, outcome: 'target', result_brl: 30.8, gross_brl: 39, fees_brl: 0.5, ir_brl: 7.7, opened_at: '2026-12-22T15:00:00Z', closed_at: '2026-12-22T15:30:00Z', strategy: 'pullback' },
      { id: 'b', asset: 'WDO', symbol: 'WDOF27', side: 'SELL', contracts: 1, entry_price: 5400, exit_price: 5405, outcome: 'stop', result_brl: -55.4, gross_brl: -55, fees_brl: 0.4, ir_brl: 0, opened_at: '2026-12-22T16:00:00Z', closed_at: '2026-12-22T16:10:00Z', strategy: 'breakout' },
      { id: 'c', asset: 'WDO', symbol: 'WDOF27', side: 'SELL', contracts: 1, entry_price: 5400, exit_price: 5390, outcome: 'target', result_brl: 75.68, gross_brl: 95, fees_brl: 0.4, ir_brl: 18.92, opened_at: '2026-12-22T17:00:00Z', closed_at: '2026-12-22T17:20:00Z', strategy: 'breakout' },
      { id: 'd', asset: 'WIN', symbol: 'WING27', side: 'BUY', contracts: 1, entry_price: 169000, opened_at: '2026-12-22T18:00:00Z', closed_at: null },
    ];
    const r = b3PaperReportRows(rows, { capital: 10000 });
    expect(r.resumo).toMatchObject({
      total: 4, abertas: 1, encerradas: 3, acertos: 2, perdas: 1, taxaAcertoPct: 66.7,
      liquidoBrl: 51.08, expectativaBrl: 17.03, profitFactor: 1.92, drawdownMaxBrl: 55.4, piorTradeBrl: -55.4,
      diasPositivosPct: 100, resultadoPctCapital: 0.51,
      tradesComCustos: 3, brutoBrl: 79, emolumentosBrl: 1.3, irBrl: 26.62,
    });
    expect(r.operacoes[0]).toMatchObject({
      id: 'a', estrategia: 'pullback', brutoBrl: 39, emolumentosBrl: 0.5, irBrl: 7.7, liquidoBrl: 30.8,
    });
    expect(r.curva.map((p: any) => p.acumuladoBrl)).toEqual([30.8, -24.6, 51.08]);
    expect(r.porAtivo).toMatchObject([
      { chave: 'WDO', trades: 2, liquidoBrl: 20.28, taxaAcertoPct: 50 },
      { chave: 'WIN', trades: 1, liquidoBrl: 30.8, taxaAcertoPct: 100 },
    ]);
    expect(r.porEstrategia).toMatchObject([
      { chave: 'breakout', trades: 2, liquidoBrl: 20.28 },
      { chave: 'pullback', trades: 1, liquidoBrl: 30.8 },
    ]);
    expect(r.porDia).toMatchObject([{ chave: '2026-12-22', trades: 3, liquidoBrl: 51.08 }]);
    expect(r.porHorario.map((g: any) => g.chave)).toEqual(['12', '13', '14']);
    expect(b3PaperReportRows(rows, { asset: 'WDO' }).resumo).toMatchObject({ encerradas: 2, liquidoBrl: 20.28 });
    expect(b3PaperReportRows(rows, { outcome: 'stop' }).resumo).toMatchObject({ encerradas: 1, liquidoBrl: -55.4 });
    expect(b3PaperReportRows(rows, { from: '2026-12-23' }).resumo).toMatchObject({ encerradas: 0, liquidoBrl: 0 });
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

describe('[tradingChat] simulação paper de entradas B3', () => {
  // 22/12/2026 (terça) 11:00 BRT: pregão aberto, fora da janela bloqueada e sem ser véspera de feriado.
  const agora = new Date('2026-12-22T14:00:00Z');
  const quote = { symbol: 'WING27', price: 169000, updated_at: agora.toISOString(), quote_time: agora.toISOString() };
  const candles = Array.from({ length: 40 }, (_, i) => ({
    bucket_start: new Date(Date.parse('2026-12-22T14:00:00Z') + i * 60000).toISOString(),
    open: 168500 + i * 5, high: 168510 + i * 5, low: 168490 + i * 5, close: 168500 + i * 5, trades: 100 + i,
  }));

  test('agenda e sessão B3 em BRT', () => {
    expect(b3SessionOpen(agora)).toBe(true);
    expect(b3SessionOpen(new Date('2026-12-23T21:00:00Z'))).toBe(false); // 18:00 BRT, após 17:50
    expect(b3SessionOpen(new Date('2026-12-24T14:00:00Z'))).toBe(false); // véspera de Natal
    expect(b3ActiveContract('WIN', agora)).toBe('WING27');
    expect(b3ActiveContract('WDO', agora)).toBe('WDOF27');
  });

  test('backtest paper não grava nem envia ordem e respeita o teto de risco', () => {
    const r = b3BacktestEntries(candles, 'WING27', { strategy: 'cruzamento', capital: 10000 });
    expect(r.simbolo).toBe('WING27');
    expect(r.velas).toBe(40);
    expect(r.candlesInvalidos).toBe(0);
    expect(r.lacunas).toBe(0);
    expect(r.entradas + r.abertas).toBeGreaterThanOrEqual(0);
    expect(r.piorPerdaBrl).toBeLessThanOrEqual(0);
    expect(r.drawdownMaxBrl).toBeLessThanOrEqual(0);
    expect(r.aviso).toContain('sem ordens');
    expect(r.aviso).toContain('emolumentos B3');
    expect(r.brutoBrl - r.emolumentosBrl - r.irBrl).toBeCloseTo(r.liquidoBrl, 1);
    expect(r.irBrl).toBeGreaterThanOrEqual(0);
    expect(r.emolumentosBrl).toBeGreaterThanOrEqual(0);
    expect(r.porHorario).toEqual(expect.any(Array));
    expect(r.diasPositivosPct === null || (r.diasPositivosPct >= 0 && r.diasPositivosPct <= 100)).toBe(true);
    expect(r.walkForward === null || (r.walkForward.primeiraMetade.entradas + r.walkForward.segundaMetade.entradas === r.entradas)).toBe(true);
    expect(b3ExecutionRefusal('simulate_b3_entries', { symbol: 'WING27' })).toBeNull();
    expect(b3ExecutionRefusal('open_b3_paper_trade', { symbol: 'WING27' })).toBeNull();
    expect(b3ExecutionRefusal('close_b3_paper_trade', { symbol: 'WING27' })).toBeNull();
    expect(b3ExecutionRefusal('execute_order', { symbol: 'WING27' })).toBe(B3_REFUSAL);
  });

  test('backtest ignora véspera de feriado e primeiros/últimos minutos', () => {
    const eve = candles.map((c) => ({ ...c, bucket_start: c.bucket_start.replace('2026-12-22', '2026-12-23') }));
    const r = b3BacktestEntries(eve, 'WING27', { strategy: 'cruzamento', capital: 10000 });
    expect(r.entradas).toBe(0);
    // 21 candles de aquecimento (08:39–08:59 BRT) + 4 candles nos primeiros minutos (09:00–09:03 BRT).
    const early = Array.from({ length: 25 }, (_, i) => ({
      bucket_start: new Date(Date.parse('2026-12-22T11:39:00Z') + i * 60000).toISOString(),
      open: 168500 + i * 5, high: 168510 + i * 5, low: 168490 + i * 5, close: 168500 + i * 5, trades: 100 + i,
    }));
    expect(b3BacktestEntries(early, 'WING27', { strategy: 'cruzamento', capital: 10000 }).entradas).toBe(0);
    // 40 candles só nos últimos minutos/fechamento (17:46–18:25 BRT) → nenhuma entrada.
    const late = Array.from({ length: 40 }, (_, i) => ({
      bucket_start: new Date(Date.parse('2026-12-22T20:46:00Z') + i * 60000).toISOString(),
      open: 168500 + i * 5, high: 168510 + i * 5, low: 168490 + i * 5, close: 168500 + i * 5, trades: 100 + i,
    }));
    expect(b3BacktestEntries(late, 'WING27', { strategy: 'cruzamento', capital: 10000 }).entradas).toBe(0);
  });

  test('entrada paper calcula stop/alvo dentro dos limites do painel', () => {
    const ok = b3PaperEntryCheck({ args: { symbol: 'WING27', side: 'BUY', capital: 10000 }, quote, history: [], now: agora });
    expect(ok.allowed).toBe(true);
    if (!ok.allowed) return;
    expect(ok.preview.stopLoss).toBeLessThan(ok.preview.entryPrice);
    expect(ok.preview.takeProfit).toBeGreaterThan(ok.preview.entryPrice);
    expect(ok.preview.riskBrl).toBeLessThanOrEqual(50 + 1e-6);
    expect(ok.preview.stopPct).toBeLessThanOrEqual(0.5 + 1e-6);
    expect(describeAction('open_b3_paper_trade', { symbol: 'WING27', side: 'BUY', contracts: 1 })).toContain('paper');
  });

  test('bloqueia pregão fechado, cotação antiga, stop largo e kill switch', () => {
    expect(b3PaperEntryCheck({ args: { symbol: 'WING27', side: 'BUY' }, quote, history: [], now: new Date('2026-12-23T21:00:00Z') }).allowed).toBe(false);
    expect(b3PaperEntryCheck({ args: { symbol: 'WING27', side: 'BUY' }, quote: { ...quote, updated_at: '2026-12-22T13:55:00Z' }, history: [], now: agora }).allowed).toBe(false);
    expect(b3PaperEntryCheck({ args: { symbol: 'WING27', side: 'BUY', stop_loss: 165000 }, quote, history: [], now: agora }).allowed).toBe(false);
    const perdas = [1, 2, 3].map((i) => ({ asset: 'WIN', opened_at: agora.toISOString(), closed_at: new Date(agora.getTime() - i * 60000).toISOString(), result_brl: -30, outcome: 'stop' }));
    expect(b3PaperEntryCheck({ args: { symbol: 'WING27', side: 'BUY' }, quote, history: perdas, now: agora }).allowed).toBe(false);
    // Véspera de feriado (23/12) e primeiros minutos (09:02 BRT) bloqueiam a entrada paper.
    expect(b3PaperEntryCheck({ args: { symbol: 'WING27', side: 'BUY' }, quote: { ...quote, updated_at: '2026-12-23T14:00:00Z' }, history: [], now: new Date('2026-12-23T14:00:00Z') })).toMatchObject({ allowed: false, reason: expect.stringContaining('Véspera de feriado') });
    expect(b3PaperEntryCheck({ args: { symbol: 'WING27', side: 'BUY' }, quote: { ...quote, updated_at: '2026-12-22T12:02:00Z' }, history: [], now: new Date('2026-12-22T12:02:00Z') })).toMatchObject({ allowed: false, reason: expect.stringContaining('Primeiros 5 minutos') });
  });

  test('cooldown de 15 min após stop no mesmo ativo bloqueia nova entrada paper', () => {
    const stop = [{ asset: 'WIN', opened_at: '2026-12-22T14:00:00Z', closed_at: '2026-12-22T14:10:00Z', result_brl: -21.5, outcome: 'stop' }];
    const at = new Date('2026-12-22T14:20:00Z'); // 11:20 BRT, 10 min após o stop
    const blocked = b3PaperEntryCheck({ args: { symbol: 'WING27', side: 'BUY' }, quote: { ...quote, updated_at: at.toISOString() }, history: stop, now: at });
    expect(blocked).toMatchObject({ allowed: false, reason: expect.stringContaining('Cooldown pós-stop') });
    const later = new Date('2026-12-22T14:26:00Z'); // 11:26 BRT, 16 min após o stop
    expect(b3PaperEntryCheck({ args: { symbol: 'WING27', side: 'BUY' }, quote: { ...quote, updated_at: later.toISOString() }, history: stop, now: later }).allowed).toBe(true);
  });
});

describe('[tradingChat] gate de administrador', () => {
  const chatReq = (action: string) => new Request('https://example.com/functions/v1/bybit-trading', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action }),
  });
  const neverExec = async () => { throw new Error('exec não deveria ser chamado sem admin'); };

  test('recusa chat sem usuário admin verificado e sem cair no ANON_ID', async () => {
    const semCaller = await handleTradingChat(chatReq('chat_history'), neverExec, { userId: null, internal: false });
    expect(semCaller.status).toBe(403);
    const semObjeto = await handleTradingChat(chatReq('chat_send'), neverExec, undefined as never);
    expect(semObjeto.status).toBe(403);
    const internaSemUsuario = await handleTradingChat(chatReq('chat_clear'), neverExec, { userId: null, internal: false });
    expect(internaSemUsuario.status).toBe(403);
  });
});
