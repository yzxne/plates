import { describe, expect, it } from 'vitest';
import { estimateStartWeight, fillBlankWeights, standardFor, strengthFactor } from '../../shared/startWeight';
import type { Exercise, Workout } from '../../shared/training';

const ex = (id: string, name: string, equipment: string): Exercise => ({ id, name, equipment, primary: [], secondary: [], rest_sec: 90, notes: '' });
const workout = (exerciseId: string, weight: number, reps: number): Workout => ({
  id: `w-${exerciseId}`, routine_id: '', name: '', date: '2026-12-01', start_time: '2026-12-01T10:00:00Z', end_time: '2026-12-01T11:00:00Z', notes: '',
  exercises: [{ exercise_id: exerciseId, rest_sec: 90, note: '', sets: [{ type: 'N', weight_lb: weight, reps, completed: true } as never] }],
} as unknown as Workout);

describe('starting weight estimates', () => {
  it('matches exercises by name and equipment, specific names first', () => {
    expect(standardFor({ name: 'Seated Calf Raise', equipment: 'Machine' })).toBe(0.5);
    expect(standardFor({ name: 'Standing Calf Raise', equipment: 'Machine' })).toBe(0.9);
    expect(standardFor({ name: 'Bicep Curl (Cable)', equipment: 'Cable' })).toBe(0.4);
    expect(standardFor({ name: 'Shrug (Machine)', equipment: 'Machine' })).toBe(0.5);
    expect(standardFor({ name: 'Nordic Curl', equipment: 'Bodyweight' })).toBe(null);
  });

  it('scales by how strong you are on lifts you have logged', () => {
    const bench = ex('b', 'Bench Press', 'Barbell');
    const pulldown = ex('p', 'Lat Pulldown', 'Cable');
    // 10-rep weights at 1.5× the table (bench 0.75 × 180 × 1.5 ≈ 200)
    const history = [workout('b', 200, 10), workout('p', 175, 10)];
    const f = strengthFactor([bench, pulldown], history, 180);
    expect(f).toBeGreaterThan(1.3);
    expect(f).toBeLessThan(1.6);
    expect(estimateStartWeight(ex('c', 'Seated Calf Raise', 'Machine'), f, 180)).toBe(Math.round((0.5 * 180 * f) / 5) * 5);
    expect(strengthFactor([bench], [], 180)).toBe(1); // nothing logged → table as is
  });

  it('rounds light weights to 2.5 lb', () => {
    expect(estimateStartWeight(ex('l', 'Lateral Raise', 'Dumbbell'), 1, 180)).toBe(15);
  });

  it('fills blank planned sets from a neighbouring working set', () => {
    const planned = [{ type: 'W' as const }, { type: 'N' as const }, { type: 'N' as const }, { type: 'N' as const }];
    expect(fillBlankWeights(planned, [95, 135, 135, null])).toEqual([95, 135, 135, 135]);
    expect(fillBlankWeights(planned, [null, null, 135, 135])).toEqual([135, 135, 135, 135]);
    expect(fillBlankWeights(planned, [null, null, null, null])).toEqual([null, null, null, null]);
  });
});
