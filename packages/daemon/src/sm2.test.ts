import { describe, expect, it } from 'vitest';
import { computeNextSm2State } from './sm2.js';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('computeNextSm2State', () => {
  it('resets missed drill to 24h (1 day) interval and lowers ease factor', () => {
    const now = 1_700_000_000_000;
    const next = computeNextSm2State(null, false, now);
    expect(next.repetitions).toBe(0);
    expect(next.intervalDays).toBe(1);
    expect(next.easeFactor).toBe(2.3);
    expect(next.nextReviewAtMs).toBe(now + 1 * DAY_MS);
  });

  it('progresses a missed drill from 24h -> 3d -> growing intervals on subsequent correct answers', () => {
    const t0 = 1_700_000_000_000;
    const missed = computeNextSm2State(null, false, t0);
    expect(missed.intervalDays).toBe(1);

    const t1 = missed.nextReviewAtMs;
    const firstRight = computeNextSm2State(missed, true, t1);
    expect(firstRight.repetitions).toBe(1);
    expect(firstRight.intervalDays).toBe(3);
    expect(firstRight.nextReviewAtMs).toBe(t1 + 3 * DAY_MS);

    const t2 = firstRight.nextReviewAtMs;
    const secondRight = computeNextSm2State(firstRight, true, t2);
    expect(secondRight.repetitions).toBe(2);
    expect(secondRight.intervalDays).toBeGreaterThanOrEqual(6);
    expect(secondRight.nextReviewAtMs).toBe(t2 + secondRight.intervalDays * DAY_MS);

    const t3 = secondRight.nextReviewAtMs;
    const thirdRight = computeNextSm2State(secondRight, true, t3);
    expect(thirdRight.repetitions).toBe(3);
    expect(thirdRight.intervalDays).toBeGreaterThan(secondRight.intervalDays);
  });

  it('clamps easeFactor between 1.3 and 3.0', () => {
    let state = computeNextSm2State(null, false, 1000);
    for (let i = 0; i < 15; i++) {
      state = computeNextSm2State(state, false, 1000 + i * 1000);
    }
    expect(state.easeFactor).toBe(1.3);

    for (let i = 0; i < 30; i++) {
      state = computeNextSm2State(state, true, 100_000 + i * 1000);
    }
    expect(state.easeFactor).toBe(3.0);
  });
});
