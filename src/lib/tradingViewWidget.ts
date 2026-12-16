import type { ComponentType } from 'react';
import TradingViewWidgetModule from 'react-tradingview-widget';

/**
 * O pacote é UMD. No build de produção o import default já é o componente, mas
 * no servidor de desenvolvimento o Vite pode entregar `{ default: componente }`.
 * Renderizar esse objeto como elemento React derruba o painel inteiro com
 * "Element type is invalid". Aqui o componente é resolvido uma única vez.
 */
function resolveWidget(candidate: unknown): unknown {
  let current: unknown = candidate;
  for (let depth = 0; depth < 5 && current && typeof current !== 'function'; depth += 1) {
    current = (current as { default?: unknown }).default;
  }
  return typeof current === 'function' ? current : null;
}

export const TradingViewWidget = resolveWidget(TradingViewWidgetModule) as
  | ComponentType<Record<string, unknown>>
  | null;
