export interface Sm2State {
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
  nextReviewAtMs: number;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MIN_EASE_FACTOR = 1.3;
const DEFAULT_EASE_FACTOR = 2.5;

/**
 * Pure SM-2 spaced repetition interval calculator.
 * Missed drills reset repetitions to 0 and resurface in 24h (1 day).
 * Correct drills progress: 1d (24h) -> 3d -> growing intervals (interval * easeFactor).
 */
export function computeNextSm2State(
  prev: Partial<Sm2State> | null | undefined,
  correct: boolean,
  nowMs: number = Date.now(),
): Sm2State {
  const prevEase =
    typeof prev?.easeFactor === 'number' && Number.isFinite(prev.easeFactor)
      ? Math.max(MIN_EASE_FACTOR, prev.easeFactor)
      : DEFAULT_EASE_FACTOR;
  const prevInterval =
    typeof prev?.intervalDays === 'number' && prev.intervalDays > 0 ? prev.intervalDays : 0;
  const prevReps =
    typeof prev?.repetitions === 'number' && prev.repetitions >= 0 ? Math.floor(prev.repetitions) : 0;

  if (!correct) {
    const easeFactor = Number(Math.max(MIN_EASE_FACTOR, prevEase - 0.2).toFixed(2));
    const intervalDays = 1; // 24 hours
    return {
      easeFactor,
      intervalDays,
      repetitions: 0,
      nextReviewAtMs: nowMs + intervalDays * MS_PER_DAY,
    };
  }

  const repetitions = prevReps + 1;
  let intervalDays: number;
  if (repetitions === 1) {
    intervalDays = 1; // 24 hours
  } else if (repetitions === 2) {
    intervalDays = 3; // 3 days
  } else {
    intervalDays = Math.max(4, Math.round(Math.max(3, prevInterval) * prevEase));
  }

  const easeFactor = Number(Math.max(MIN_EASE_FACTOR, prevEase + 0.1).toFixed(2));

  return {
    easeFactor,
    intervalDays,
    repetitions,
    nextReviewAtMs: nowMs + intervalDays * MS_PER_DAY,
  };
}
