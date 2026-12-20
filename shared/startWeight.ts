// Starting weight for an exercise you've never logged (or a planned set with no weight).
// 1. A typical working weight for ~8–12 reps, as a fraction of bodyweight (an intermediate lifter; our own rough table).
// 2. Scaled by how strong you are on the lifts you HAVE logged: the median of (your weight ÷ the table's) across them.
// Only a first guess: the app labels it "≈ estimate" and your first logged session replaces it.
import { bestsFor, weightStep, type Exercise, type PlannedSet, type Workout } from './training';

/** [name pattern, equipment pattern or null = any, fraction of bodyweight]. First match wins, so specific names go first. */
const STANDARDS: [RegExp, RegExp | null, number][] = [
  // Legs
  [/leg press/, null, 2.0],
  [/calf press/, null, 1.2],
  [/single leg calf/, null, 0.15],
  [/seated calf/, null, 0.5],
  [/calf raise/, null, 0.9],
  [/pendulum|hack squat/, null, 1.0],
  [/front squat/, null, 0.7],
  [/split squat|lunge/, /dumbbell/, 0.25],
  [/split squat|lunge/, null, 0.5],
  [/squat/, null, 0.9],
  [/single leg romanian/, null, 0.2],
  [/romanian|rdl|stiff/, null, 0.8],
  [/deadlift/, null, 1.1],
  [/hip thrust/, null, 1.0],
  [/leg extension/, null, 0.6],
  [/leg curl/, null, 0.5],
  [/abduction|adduction/, /machine/, 0.5],
  // Chest
  [/fly|pec deck|butterfly|crossover/, /machine/, 0.5],
  [/fly|crossover/, /cable/, 0.12],
  [/fly/, /dumbbell/, 0.12],
  [/incline.*press|incline bench/, /dumbbell/, 0.25],
  [/press|bench/, /dumbbell/, 0.28],
  [/incline.*(press|bench)/, /machine/, 0.6],
  [/chest press|bench press/, /machine/, 0.7],
  [/incline bench/, /barbell/, 0.65],
  [/bench press|floor press/, /barbell/, 0.75],
  [/dip/, /bodyweight/, 0.15],
  // Shoulders
  [/lateral raise/, /machine/, 0.15],
  [/lateral raise/, /cable/, 0.1],
  [/lateral raise/, null, 0.08],
  [/rear delt|reverse fly/, /machine/, 0.4],
  [/rear delt|reverse fly/, null, 0.07],
  [/face pull/, null, 0.25],
  [/shoulder press|overhead press|military/, /dumbbell/, 0.18],
  [/shoulder press|overhead press|military/, null, 0.45],
  // Back
  [/pulldown/, null, 0.65],
  [/pull-?up|chin-?up/, /bodyweight/, 0.1],
  [/straight arm|pullover/, null, 0.3],
  [/single arm.*row|dumbbell row|row \(dumbbell\)/, null, 0.3],
  [/t[- ]?bar/, null, 0.45],
  [/cable row|seated.*row|low row/, null, 0.65],
  [/row/, /machine/, 0.6],
  [/row/, null, 0.6],
  [/kelso/, null, 0.6],
  [/shrug/, /dumbbell/, 0.35],
  [/shrug/, /machine/, 0.5],
  [/shrug/, null, 0.8],
  [/back extension|hyperextension/, /machine/, 0.6],
  // Arms
  [/reverse wrist/, null, 0.08],
  [/wrist curl/, null, 0.12],
  [/preacher/, /machine/, 0.4],
  [/preacher|incline curl|concentration/, null, 0.2],
  [/hammer/, null, 0.25],
  [/single arm curl|curl.*single arm/, /cable/, 0.2],
  [/curl/, /cable/, 0.4],
  [/curl/, /barbell/, 0.35],
  [/curl/, /dumbbell/, 0.25],
  [/curl/, /machine/, 0.3],
  [/single arm.*(pushdown|extension)/, null, 0.2],
  [/pushdown/, null, 0.3],
  [/overhead.*extension|triceps extension/, /cable/, 0.35],
  [/overhead.*extension|triceps extension/, /dumbbell/, 0.18],
  [/triceps extension/, /machine/, 0.4],
  [/skull|jm press/, null, 0.3],
  // Core
  [/cable crunch/, null, 0.4],
  [/crunch/, /machine/, 0.5],
];

export function standardFor(e: Pick<Exercise, 'name' | 'equipment'>): number | null {
  const name = e.name.toLowerCase();
  const eq = (e.equipment ?? '').toLowerCase();
  for (const [re, eqRe, f] of STANDARDS) if (re.test(name) && (!eqRe || eqRe.test(eq))) return f;
  return null;
}

/**
 * How you compare with the table: median of (your 10-rep weight, from your best est. 1RM, ÷ table weight) over exercises you've
 * logged. 1 when there's nothing to compare. Clamped to 0.4–2 so one odd machine can't skew it much.
 */
export function strengthFactor(exercises: Exercise[], history: Workout[], bodyweight: number): number {
  const ratios: number[] = [];
  for (const e of exercises) {
    const f = standardFor(e);
    if (!f) continue;
    const tenRep = bestsFor(e.id, history).e1rm * 0.75; // Epley: 10 reps ≈ 75 % of 1RM
    if (tenRep > 0) ratios.push(tenRep / (f * bodyweight));
  }
  if (!ratios.length) return 1;
  ratios.sort((a, b) => a - b);
  const m = ratios.length % 2 ? ratios[(ratios.length - 1) / 2]! : (ratios[ratios.length / 2 - 1]! + ratios[ratios.length / 2]!) / 2;
  return Math.min(2, Math.max(0.4, m));
}

const round = (lb: number) => {
  const step = weightStep(lb);
  return Math.max(step, Math.round(lb / step) * step);
};

/** Estimated working weight in lb, or null (bodyweight moves, or no match in the table). */
export function estimateStartWeight(e: Exercise, factor: number, bodyweight: number): number | null {
  const f = standardFor(e);
  return f ? round(f * bodyweight * factor) : null;
}

/** Blank weights in a plan: copy the nearest earlier filled working set (later sets usually match), else the next one. */
export function fillBlankWeights(planned: Pick<PlannedSet, 'type'>[], weights: (number | null)[]): (number | null)[] {
  const out = [...weights];
  for (let i = 0; i < out.length; i++) {
    if (out[i] != null) continue;
    let w: number | null = null;
    for (let j = i - 1; j >= 0 && w == null; j--) if (planned[j]?.type !== 'W') w = out[j] ?? null;
    for (let j = i + 1; j < out.length && w == null; j++) if (planned[j]?.type !== 'W') w = weights[j] ?? null;
    out[i] = w;
  }
  return out;
}
