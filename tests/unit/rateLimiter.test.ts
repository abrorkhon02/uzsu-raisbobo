import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../../src/assistant';

describe('the hourly limit', () => {
  it('keeps the last slot for the answer when an optional call asks for one', () => {
    const limiter = new RateLimiter(3);
    expect(limiter.take(1, 0)).toBe(true);
    expect(limiter.take(1, 0, 1)).toBe(true);
    expect(limiter.take(1, 0, 1)).toBe(false);
    expect(limiter.take(1, 0)).toBe(true);
    expect(limiter.take(1, 0)).toBe(false);
  });
});
