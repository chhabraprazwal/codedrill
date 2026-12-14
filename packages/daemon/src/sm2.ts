const DAY_MS = 24 * 60 * 60 * 1000;

export interface Sm2State {
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
  nextReviewAtMs: number;
}

/**
 * Computes the next SM-2 spaced repetition state for a drill attempt.
 * - Missed drills reset repetitions to 0 and resurface in 24h (1 day).
 * - First correct answer schedules review in 3 days (so a missed drill resurfaces at 24h -> 3d).
 * - Second correct answer schedules review in 6 days (or 3 * easeFactor).
 * - Subsequent correct answers multiply interval by easeFactor.
 */
export function computeNextSm2State(
  prev: Partial<Sm2State> | null | undefined,
  correct: boolean,
  nowMs: number = Date.now(),
): Sm2State {
  const prevEase = prev?.easeFactor ?? 2.5;
  const prevInterval = prev?.intervalDays ?? 0;
  const prevReps = prev?.repetitions ?? 0;

  if (!correct) {
    const easeFactor = Math.max(1.3, Number((prevEase - 0.2).toFixed(2)));
    const intervalDays = 1; // Resurface in 24 hours
    return {
      easeFactor,
      intervalDays,
      repetitions: 0,
      nextReviewAtMs: nowMs + intervalDays * DAY_MS,
    };
  }

  const repetitions = prevReps + 1;
  const easeFactor = Math.min(3.0, Math.max(1.3, Number((prevEase + 0.1).toFixed(2))));

  let intervalDays: number;
  if (prevReps === 0) {
    intervalDays = 3; // 24h -> 3d progression after a miss or initial mastery
  } else if (prevReps === 1) {
    intervalDays = Math.max(6, Math.round(prevInterval * easeFactor));
  } else {
    intervalDays = Math.max(prevInterval + 1, Math.round(prevInterval * easeFactor));
  }

  return {
    easeFactor,
    intervalDays,
    repetitions,
    nextReviewAtMs: nowMs + intervalDays * DAY_MS,
  };
}
