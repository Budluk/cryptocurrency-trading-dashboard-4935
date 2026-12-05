/** Display-only freshness: never changes entry gates or sends an order. */
export const SIGNAL_FRESHNESS_MS = 5 * 60 * 1000;

export function signalFreshness(timestamp: string, now = Date.now()): 'recent' | 'stale' | 'invalid' {
  const received = Date.parse(timestamp);
  if (!Number.isFinite(received) || received > now + 60_000) return 'invalid';
  return now - received > SIGNAL_FRESHNESS_MS ? 'stale' : 'recent';
}