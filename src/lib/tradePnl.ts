/**
 * Convenção única de PnL do painel.
 *
 * `quantity` é a quantidade do ativo base. A alavancagem define o tamanho da
 * margem e do nocional, mas **não multiplica o PnL absoluto**: ele já está
 * embutido na quantidade negociada. Multiplicar pela alavancagem aqui faria o
 * lucro de uma posição 5x aparecer como 25x.
 *
 * A alavancagem entra apenas no PnL percentual (retorno sobre a margem).
 */

export type PnlSide = "Buy" | "Sell" | "BUY" | "SELL";

const isBuy = (side: PnlSide): boolean => side === "Buy" || side === "BUY";

/** PnL em USDT, sem multiplicar pela alavancagem. */
export function calculateTradePnl(
  side: PnlSide,
  entryPrice: number,
  exitPrice: number,
  quantity: number,
): number {
  const values = [entryPrice, exitPrice, quantity];
  if (!values.every(Number.isFinite)) return 0;
  if (entryPrice <= 0 || exitPrice <= 0 || quantity <= 0) return 0;

  const direction = isBuy(side) ? exitPrice - entryPrice : entryPrice - exitPrice;
  return direction * quantity;
}

/** Retorno percentual sobre a margem; `leverage` é o multiplicador (5 = 5x). */
export function calculateTradePnlPercent(
  side: PnlSide,
  entryPrice: number,
  exitPrice: number,
  leverage = 1,
): number {
  if (!Number.isFinite(leverage) || leverage <= 0) return 0;
  const pnl = calculateTradePnl(side, entryPrice, exitPrice, 1);
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) return 0;
  return (pnl / entryPrice) * 100 * leverage;
}
