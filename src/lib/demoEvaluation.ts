export type EvaluationTrade = {
  id: string; created_at: string; pnl: number; entry_price: number; exit_price: number; quantity: number;
};

/** Hypothetical costs only. Never edits the paper ledger or account balance. */
export function evaluateDemoTrades(trades: EvaluationTrade[], feePct: number) {
  if (!Number.isFinite(feePct) || feePct < 0 || feePct > 1) return null;
  let gross = 0, costs = 0, wins = 0, losses = 0, streak = 0, maxLossStreak = 0;
  let equity = 0, peak = 0, maxDrawdown = 0;
  let count = 0;
  for (const trade of [...trades].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id))) {
    if (!Number.isFinite(Date.parse(trade.created_at)) || ![trade.pnl, trade.entry_price, trade.exit_price, trade.quantity].every(Number.isFinite) || trade.entry_price <= 0 || trade.exit_price <= 0 || trade.quantity <= 0) continue;
    const cost = (trade.entry_price + trade.exit_price) * trade.quantity * feePct / 100;
    const net = trade.pnl - cost;
    count++; gross += trade.pnl; costs += cost; equity += net;
    if (net > 0) wins++;
    if (net < 0) { losses++; streak++; } else streak = 0;
    maxLossStreak = Math.max(maxLossStreak, streak);
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }
  return { count, gross, costs, net: gross - costs, wins, losses, winRate: count ? wins / count * 100 : 0, maxLossStreak, maxDrawdown };
}