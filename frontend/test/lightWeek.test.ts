import { beforeEach, describe, expect, it } from 'vitest';
import { startWorkout } from '../src/activeWorkout';
import { getLightWeek, setLightWeek } from '../src/lightWeek';
import { shiftDate, today } from '../src/dates';
import { safeStore } from '../src/storage';
import { findStall, isLight, lightWeight, previousSets, recentSessions, type LoggedSet, type Routine, type Workout } from '../../shared/training';

const set = (weight_lb: number, reps: number): LoggedSet => ({ id: 's', type: 'N', weight_lb, reps, rep_min: 8, rep_max: 10, completed: true, rpe: null, note: '' });
const wk = (name: string, day: string, lb: number): Workout => ({
  id: day, routine_id: 'r', name, date: day, start_time: `${day}T10:00:00Z`, end_time: `${day}T11:00:00Z`, notes: '',
  exercises: [{ exercise_id: 'b', rest_sec: 90, note: '', sets: [set(lb, 10)] }],
});
const routine: Routine = { id: 'r', name: 'Upper', notes: '', folder: '', sort_order: 0,
  items: [{ id: 'i', exercise_id: 'b', position: 0, rest_sec: 90, notes: '', sets: [{ type: 'N', weight_lb: 100, rep_min: 8, rep_max: 10 }] }] };

describe('light week', () => {
  beforeEach(() => { setLightWeek(null); });

  it('lasts 7 days, keeps its end date when the % changes, and ends by itself', () => {
    expect(setLightWeek(70)).toEqual({ pct: 70, until: shiftDate(today(), 6) });
    expect(setLightWeek(60)?.until).toBe(shiftDate(today(), 6));
    safeStore.setItem('plates.lightWeek.v1', JSON.stringify({ pct: 70, until: shiftDate(today(), -1) }));
    expect(getLightWeek()).toBeNull();
  });

  it('starts at 70%, tagged, without marking an increase', () => {
    expect(lightWeight(180, 70)).toBe(125);
    expect(lightWeight(5, 70)).toBe(2.5);
    const history = [wk('Upper', '2026-12-20', 100)];
    const normal = startWorkout(routine, undefined, (id) => recentSessions(id, history)).workout;
    expect(normal.exercises[0]!.sets[0]).toMatchObject({ weight_lb: 105, suggested: true });
    const light = startWorkout(routine, undefined, (id) => recentSessions(id, history), undefined, 70).workout;
    expect(light.name).toBe('Upper (light day)');
    expect(light.exercises[0]!.why).toBe('Light day: 75 lb (70% of 105 lb)');
    expect(light.exercises[0]!.sets[0]).toMatchObject({ weight_lb: 75, suggested: false });
  });

  it("light days don't pull next week's weights down", () => {
    const history = [wk('Upper', '2026-12-20', 100), wk('Upper (light day)', '2026-12-28', 70), wk('Upper (light day)', '2026-12-31', 70)];
    expect(isLight(history[1]!)).toBe(true);
    expect(previousSets('b', history)[0]!.weight_lb).toBe(100);
    expect(startWorkout(routine, undefined, (id) => recentSessions(id, history)).workout.exercises[0]!.sets[0]!.weight_lb).toBe(105);
    expect(findStall('b', [...history, wk('Upper (light day)', '2027-01-02', 70)], '2027-02-10')).toBeNull();
  });
});
