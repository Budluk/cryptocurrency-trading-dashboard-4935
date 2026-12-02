/** Operação em andamento exibida no gráfico do chat. */

export type TradeProposal = {
  summary: string;
  tool?: string;
  args?: Record<string, unknown>;
  token?: string;
};

export type TradeChatMessage = {
  id: string;
  content: string;
  proposal?: TradeProposal | null;
  proposal_status?: string | null;
  simulated?: boolean;
};

export type ActiveTrade = {
  id: string;
  symbol: string;
  side: string;
  entry?: number;
  entryEstimated?: boolean;
  stopLoss?: number;
  takeProfit?: number;
  qty?: number;
  leverage?: number;
  simulated?: boolean;
};

export function asPositive(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

export function parseJsonObject(text: string): Record<string, unknown> | null {
  for (let start = text.indexOf("{"); start !== -1; start = text.indexOf("{", start + 1)) {
    for (let end = text.lastIndexOf("}"); end > start; end = text.lastIndexOf("}", end - 1)) {
      try {
        const parsed: unknown = JSON.parse(text.slice(start, end + 1));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch { /* tenta o próximo trecho */ }
    }
  }
  return null;
}

/** Última abertura executada/simulada que ainda não foi fechada pelo chat. */
export function findActiveTrade(msgs: TradeChatMessage[]): ActiveTrade | null {
  const openings = msgs
    .map((message, index) => ({ message, index }))
    .filter(({ message }) =>
      message.proposal?.tool === "execute_order" &&
      (message.proposal_status === "executed" || message.proposal_status === "simulated"),
    );
  const last = openings[openings.length - 1];
  if (!last) return null;
  const simulated = last.message.proposal_status === "simulated" || last.message.simulated === true;
  const args = last.message.proposal?.args ?? {};
  const result = parseJsonObject(last.message.content) ?? {};
  const symbol = String(args.symbol ?? result.symbol ?? "").trim();
  if (!symbol) return null;

  const after = msgs.slice(last.index + 1);
  if (!simulated) {
    const closed = after.some((message) =>
      message.proposal?.tool === "execute_close" &&
      message.proposal_status === "executed" &&
      String(message.proposal?.args?.symbol ?? "") === symbol,
    );
    if (closed) return null;
  }

  const stopUpdate = simulated ? undefined : after.find((message) =>
    message.proposal?.tool === "execute_set_stop" &&
    message.proposal_status === "executed" &&
    String(message.proposal?.args?.symbol ?? "") === symbol,
  );

  const entry = asPositive(args.price ?? args.entry ?? result.price ?? result.avgPrice ?? result.entry);

  return {
    id: last.message.id,
    symbol,
    side: String(args.side ?? result.side ?? "Buy"),
    entry,
    entryEstimated: entry === undefined,
    stopLoss: asPositive(stopUpdate?.proposal?.args?.stopLoss ?? args.stopLoss ?? result.stopLoss ?? result.stop),
    takeProfit: asPositive(stopUpdate?.proposal?.args?.takeProfit ?? args.takeProfit ?? result.takeProfit ?? result.tp),
    qty: asPositive(args.qty ?? result.qty),
    leverage: asPositive(args.leverage ?? result.leverage),
    simulated,
  };
}
