import { describe, expect, it } from 'vitest';
import { signalFreshness } from './dataFreshness';

describe('display-only signal freshness', () => {
  const now = Date.parse('2026-12-05T15:00:00Z');
  it('warns after five minutes, including an old quoted price', () => {
    expect(signalFreshness('2026-12-05T14:55:00Z', now)).toBe('recent');
    expect(signalFreshness('2026-12-05T14:54:59Z', now)).toBe('stale');
  });
  it('does not treat an invalid or future timestamp as fresh', () => {
    expect(signalFreshness('invalid', now)).toBe('invalid');
    expect(signalFreshness('2026-12-05T15:02:00Z', now)).toBe('invalid');
  });
});