// Starting weights for exercises with no history (shared/startWeight.ts), scaled to your bodyweight and logged lifts.
import { estimateStartWeight, strengthFactor } from '../../shared/startWeight';
import type { Exercise, Workout } from '../../shared/training';
import { lastWeight } from './weightData';

const DEFAULT_BODYWEIGHT = 175; // only until you've logged a weigh-in

/** Returns exercise id → estimated working weight (lb) or null. Computes your strength factor once. */
export function startEstimator(exercises: Exercise[], history: Workout[]): (exerciseId: string) => number | null {
  const bw = lastWeight()?.weight_lb ?? DEFAULT_BODYWEIGHT;
  const byId = new Map(exercises.map((e) => [e.id, e]));
  let factor: number | null = null;
  return (id) => {
    const e = byId.get(id);
    if (!e) return null;
    factor ??= strengthFactor(exercises, history, bw);
    return estimateStartWeight(e, factor, bw);
  };
}

export const estimateNote = (lb: number) => `≈ ${lb} lb: estimated starting weight (no history yet). Adjust after your first set.`;
