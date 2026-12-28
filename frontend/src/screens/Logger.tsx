import { estimateNote, startEstimator } from '../startEstimate';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { today } from '../dates';
import { loadSleep, nightOf, SHORT_SLEEP_MIN, sleepLabel, type Night } from '../sleepData';
import {
  epley1RM, findPrs, isLight, lightName, lightWeight, formatDuration, isWorkingSet, muscleProgress, previousSets, PR_LABELS, setPrs, setsPerMuscle, updatedRoutine, workoutTotals,
  type Exercise, type LoggedSet, type Pr, type Routine, type RoutineUpdate, type SetType, type Workout, type WorkoutExercise,
} from '../../../shared/training';
import { getActive, newSet, setActive, subscribeActive, type ActiveState, type RestTimer as Rest } from '../activeWorkout';
import { errorMessage } from '../api';
import { PrepCard, RampHint } from '../components/WarmupCard';
import { prepFor, rampFor } from '../../../shared/warmups';
import { BodyMap } from '../components/BodyMap';
import { MuscleBars } from '../components/Charts';
import { ActionSheet } from '../components/ActionSheet';
import { ReorderSheet } from '../components/ReorderSheet';
import { cardioFact, cardioFor, cardioKcal } from '../../../shared/cardio';
import { lastWeight } from '../weightData';
import { ExercisePicker } from '../components/ExercisePicker';
import { IconBack, IconClose } from '../components/Icons';
import { ExerciseHistory } from '../components/ExerciseHistory';
import { NumInput } from '../components/NumInput';
import { SwipeDelete } from '../components/SwipeDelete';
import { showUndo } from '../undo';
import { PlateCalc } from '../components/PlateCalc';
import { RestTimer } from '../components/RestTimer';
import { fmt } from '../format';
import { cancelRestPush, scheduleRestPush } from '../push';
import { unlockAudio } from '../sound';
import { showToast } from '../toast';
import { uuid } from '../foodData';
import { askMinutes, forRecords, loadRoutines, saveExercise, saveRoutine, saveWorkout } from '../trainData';

interface Props {
  exercises: Exercise[];
  history: Workout[];
  onMinimize: () => void;
  onDone: () => void;
}

const REST_OPTIONS = [0, 30, 45, 60, 75, 90, 120, 150, 180, 240, 300];
const restLabel = (s: number) => (s === 0 ? 'Off' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);

export function Logger({ exercises, history, onMinimize, onDone }: Props) {
  const [state, setState] = useState<ActiveState | null>(getActive());
  const [now, setNow] = useState(Date.now());
  const [picking, setPicking] = useState(false);
  const [replacing, setReplacing] = useState<number | null>(null);
  const [plates, setPlates] = useState<number | null | undefined>(undefined); // undefined = closed
  const [summary, setSummary] = useState<SummaryData | null>(null);
  const [saving, setSaving] = useState(false);
  // Exercises created or added from the library during this workout aren't in the list we were opened with.
  const [added, setAdded] = useState<Exercise[]>([]);
  const exMap = useMemo(() => new Map([...exercises, ...added].map((e) => [e.id, e])), [exercises, added]);
  const [menu, setMenu] = useState<number | null>(null);
  const [reordering, setReordering] = useState(false);
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const known = (e: Exercise) => { if (!exMap.has(e.id)) setAdded((a) => [...a, e]); };
  /** Pinned note: lives on the exercise (Exercises tab), shows every workout until you resolve it. Saved right away,
   *  so keeping or discarding routine changes at the end never affects it. */
  async function setPinned(e: Exercise, notes: string) {
    const next = { ...e, notes };
    setAdded((a) => [...a.filter((x) => x.id !== e.id), next]);
    try { await saveExercise(next, false); showToast(notes ? 'Pinned. It shows here every workout until you resolve it.' : 'Note resolved', 'info'); }
    catch (err) { setAdded((a) => [...a.filter((x) => x.id !== e.id), e]); showToast(errorMessage(err), 'error'); }
  }

  useEffect(() => subscribeActive(() => setState(getActive())), []);
  const [shortNight, setShortNight] = useState<Night | null>(null);
  useEffect(() => { void loadSleep().then((n) => { const x = nightOf(n, today()); setShortNight(x && x.asleep_min < SHORT_SLEEP_MIN ? x : null); }); }, []);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  if (summary) return <Summary data={summary} exMap={exMap} onDone={onDone} />;
  if (!state) return null;
  const w = state.workout;

  const update = (fn: (w: Workout) => Workout, rest: Rest | null | undefined = undefined) => {
    const cur = getActive();
    if (!cur) return;
    setActive({ workout: fn(structuredClone(cur.workout)), rest: rest === undefined ? cur.rest : rest });
  };
  const setRest = (r: Rest | null) => {
    if (r) scheduleRestPush((r.endsAt - Date.now()) / 1000); else cancelRestPush();
    update((x) => x, r);
  };

  const totals = workoutTotals({ ...w, end_time: new Date(now).toISOString() });

  // Warm-up / cool-down for this day (matched by workout name: Push, Pull, Legs, Upper, Lower).
  const prep = prepFor(w.name);
  const cardioMuscles = w.exercises.flatMap((ex) => { const p = exMap.get(ex.exercise_id)?.primary[0]; return p ? ex.sets.map(() => p) : []; });
  const cardioDone = (w.prep_done ?? []).includes('x:cardio');
  const prepDone = (k: 'w' | 'c') => (w.prep_done ?? []).filter((x) => x.startsWith(k + ':')).map((x) => x.slice(2));
  const togglePrep = (k: 'w' | 'c' | 'x', id: string, on: boolean) => update((x) => {
    const key = `${k}:${id}`;
    const rest = (x.prep_done ?? []).filter((d) => d !== key);
    return { ...x, prep_done: on ? [...rest, key] : rest };
  });

  function patchSet(ei: number, si: number, p: Partial<LoggedSet>) {
    update((x) => { Object.assign(x.exercises[ei]!.sets[si]!, p); return x; });
  }

  function toggleDone(ei: number, si: number) {
    unlockAudio(); // a tap is needed before iPhone allows the timer beep
    const ex = w.exercises[ei]!;
    const s = ex.sets[si]!;
    if (s.completed) { patchSet(ei, si, { completed: false, pr: false }); return; }
    const prev = previousSets(ex.exercise_id, history)[si];
    const fill: Partial<LoggedSet> = { completed: true };
    if (s.weight_lb == null && prev?.weight_lb != null) fill.weight_lb = scaled(prev.weight_lb);
    if (s.reps == null) fill.reps = prev?.reps ?? s.rep_max ?? s.rep_min ?? null;
    if (fill.reps == null && s.reps == null) { showToast('Enter reps first', 'error'); return; }
    const rest = ex.rest_sec > 0 ? { endsAt: Date.now() + ex.rest_sec * 1000, total: ex.rest_sec, ...nextUp(ei, si) } : null;
    if (rest) scheduleRestPush(ex.rest_sec);
    // Live record check: est. 1RM, heaviest weight, most weight moved in one set (history + earlier sets today).
    const done = { ...s, ...fill };
    const earlier = w.exercises.filter((x) => x.exercise_id === ex.exercise_id).flatMap((x) => x.sets).filter((x) => x.completed && x.id !== s.id);
    const prs = setPrs(ex.exercise_id, done, forRecords(history), earlier);
    fill.pr = prs.length > 0;
    update((x) => { Object.assign(x.exercises[ei]!.sets[si]!, fill); return x; }, rest);
    if (prs.length) {
      const name = exMap.get(ex.exercise_id)?.name ?? 'Exercise';
      const parts = prs.map((k) => k === 'e1rm' ? `est. 1RM ${fmt(epley1RM(done.weight_lb!, done.reps!))} lb`
        : k === 'weight' ? `heaviest ${fmt(done.weight_lb!, 1)} lb`
        : `most in one set ${fmt(done.weight_lb!, 1)} × ${done.reps} = ${fmt(done.weight_lb! * done.reps!)} lb`);
      showToast(`🏆 New PR · ${name}: ${parts.join(' · ')}`, 'ok', 5000);
    }
  }

  /** What comes after set `si` of exercise `ei` (for the rest bar): the next unchecked set here, else the next exercise. */
  function nextUp(ei: number, si: number): { title?: string; next?: string } {
    const describe = (e: number, s: number) => {
      const ex = w.exercises[e]!;
      const set = ex.sets[s]!;
      const reps = set.rep_min != null && set.rep_max != null && set.rep_min !== set.rep_max ? `${set.rep_min}–${set.rep_max}` : set.reps ?? set.rep_max ?? set.rep_min;
      const load = set.weight_lb != null ? `${fmt(set.weight_lb, 1)} lb` : 'BW';
      return {
        title: exMap.get(ex.exercise_id)?.name ?? 'Next exercise',
        next: `Next: set ${s + 1} of ${ex.sets.length}${reps != null ? ` · ${load} × ${reps}` : ''}`,
      };
    };
    const here = w.exercises[ei]!.sets.findIndex((s, i) => i > si && !s.completed);
    if (here >= 0) return describe(ei, here);
    for (let e = ei + 1; e < w.exercises.length; e++) {
      const s = w.exercises[e]!.sets.findIndex((x) => !x.completed);
      if (s >= 0) return describe(e, s);
    }
    return { title: 'Last set done', next: 'Tap Finish when you’re ready' };
  }

  /** Remove a set (swipe left or the set-type menu), with Undo. */
  function deleteSet(ei: number, si: number) {
    const cur = getActive();
    const removed = cur?.workout.exercises[ei]?.sets[si];
    if (!removed) return;
    const exId = cur!.workout.exercises[ei]!.exercise_id;
    update((x) => { x.exercises[ei]!.sets.splice(si, 1); return x; });
    showUndo(`Set ${si + 1} deleted`, {
      undo: () => update((x) => {
        const ex = x.exercises[ei];
        if (ex && ex.exercise_id === exId) ex.sets.splice(Math.min(si, ex.sets.length), 0, removed);
        return x;
      }),
    });
  }

  function addSet(ei: number) {
    update((x) => {
      const last = x.exercises[ei]!.sets.at(-1);
      x.exercises[ei]!.sets.push(newSet({ weight_lb: last?.weight_lb ?? null, rep_min: last?.rep_min ?? null, rep_max: last?.rep_max ?? null }));
      return x;
    });
  }

  function exerciseAction(ei: number, action: string) {
    if (action.startsWith('rest:')) {
      update((x) => { x.exercises[ei]!.rest_sec = Number(action.slice(5)); return x; });
    } else if (action === 'up' && ei > 0) {
      update((x) => { const [e] = x.exercises.splice(ei, 1); x.exercises.splice(ei - 1, 0, e!); return x; });
    } else if (action === 'down' && ei < w.exercises.length - 1) {
      update((x) => { const [e] = x.exercises.splice(ei, 1); x.exercises.splice(ei + 1, 0, e!); return x; });
    } else if (action === 'note') {
      update((x) => { x.exercises[ei]!.note ||= ' '; return x; });
    } else if (action === 'plates') {
      const ex = w.exercises[ei]!;
      setPlates((ex.sets.find((s) => !s.completed) ?? ex.sets.at(-1))?.weight_lb ?? null);
    } else if (action === 'replace') {
      setReplacing(ei);
    } else if (action === 'remove') {
      if (confirm(`Remove ${exMap.get(w.exercises[ei]!.exercise_id)?.name ?? 'this exercise'} from the workout?`)) {
        update((x) => { x.exercises.splice(ei, 1); return x; });
      }
    }
  }

  /** Swap one exercise for another mid-workout: same number/type of sets, last time's weights for the new one. */
  /** Light day: swapped-in and added exercises are scaled too. */
  const scaled = (lb: number | null) => (lb && w.light ? lightWeight(lb, w.light) : lb);

  function replaceExercise(ei: number, e: Exercise) {
    setReplacing(null);
    const cur = w.exercises[ei]!;
    const oldName = exMap.get(cur.exercise_id)?.name ?? 'this exercise';
    const doneSets = cur.sets.filter((s) => s.completed).length;
    if (doneSets && !confirm(`Replace ${oldName} with ${e.name}? The ${doneSets} set${doneSets > 1 ? 's' : ''} you checked off for ${oldName} will be removed.`)) return;
    const prev = previousSets(e.id, history);
    const est = prev.length ? null : startEstimator([...exMap.values()], history)(e.id);
    update((x) => {
      x.exercises[ei] = {
        exercise_id: e.id, rest_sec: e.rest_sec, note: '', why: est != null ? estimateNote(est) : '',
        sets: cur.sets.map((s, i) => newSet({ type: s.type, weight_lb: scaled(prev[i]?.weight_lb ?? prev.at(-1)?.weight_lb ?? est), rep_min: s.rep_min, rep_max: s.rep_max })),
      };
      return x;
    });
    showToast(`Swapped in ${e.name}`, 'info');
  }

  function addExercise(e: Exercise) {
    setPicking(false);
    update((x) => {
      const prev = previousSets(e.id, history);
      const est = prev.length ? null : startEstimator([...exMap.values()], history)(e.id);
      const sets = prev.length ? prev.map((p) => newSet({ type: p.type, weight_lb: scaled(p.weight_lb), reps: p.reps })) : [newSet({ weight_lb: scaled(est) })];
      x.exercises.push({ exercise_id: e.id, rest_sec: e.rest_sec, note: '', sets, ...(est != null ? { why: estimateNote(est) } : {}) });
      return x;
    });
  }

  function discard() {
    if (!confirm('Discard this workout? Nothing will be saved.')) return;
    cancelRestPush();
    setActive(null);
    onDone();
  }

  async function finish() {
    const done = w.exercises.reduce((n, e) => n + e.sets.filter((s) => s.completed).length, 0);
    const unchecked = w.exercises.reduce((n, e) => n + e.sets.filter((s) => !s.completed).length, 0);
    if (!done) { showToast('Check off at least one set, or discard the workout.', 'error'); return; }
    if (!confirm(unchecked ? `Finish workout? ${unchecked} unchecked set${unchecked > 1 ? 's' : ''} will be left out.` : 'Finish workout?')) return;
    const final: Workout = {
      ...structuredClone(w),
      name: w.light ? lightName(w.name.trim() || 'Workout') : w.name.trim() || 'Workout',
      // Cardio finisher ticked → kept with the workout (History, coach summary), since ticks aren't saved otherwise.
      notes: (() => {
        if (!cardioDone) return w.notes;
        const c = cardioFor(cardioMuscles, today());
        const line = `Cardio finisher done: ${c.title}, ${c.minutes} min`;
        return w.notes.trim() ? `${w.notes.trim()}
${line}` : line;
      })(),
      end_time: new Date().toISOString(),
      exercises: w.exercises
        .map((e) => ({ ...e, note: e.note.trim(), sets: e.sets.filter((s) => s.completed) }))
        .filter((e) => e.sets.length),
    };
    setSaving(true);
    try {
      cancelRestPush();
      const ok = await saveWorkout(final);
      setActive(null);
      if (!ok) showToast('Saved on this phone — will upload when the connection is back', 'error', 6000);
      const prs = findPrs(final, forRecords(history));
      // Routine follow-up: the weights you checked off always carry over; changed exercises wait for your Keep/Discard choice.
      let routineInfo: SummaryData['routine'] = null;
      // Light day: the routine keeps its normal weights.
      if (w.routine_id && !isLight(final)) {
        try {
          const routine = (await loadRoutines()).find((r) => r.id === w.routine_id);
          if (routine) {
            const allSets = structuredClone(w.exercises) as WorkoutExercise[];
            const probe = updatedRoutine(routine, allSets, false, uuid);
            if (!probe.structureChanged && probe.weightChanges.length) await saveRoutine(probe.routine, routine);
            routineInfo = { routine, done: allSets, structureChanged: probe.structureChanged, applied: probe.structureChanged ? null : probe };
          }
        } catch (err) {
          showToast(`Routine not updated: ${errorMessage(err)}`, 'error');
        }
      }
      setSummary({ workout: final, prs, routine: routineInfo });
    } catch (err) {
      showToast(`Not saved: ${errorMessage(err)}. Your workout is still here.`, 'error', 7000);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div class="overlay logger" role="dialog" aria-modal="true" aria-label="Workout">
      <header class="overlay-head">
        <button class="icon-btn" aria-label="Minimize workout" onClick={onMinimize}><IconClose /></button>
        <input class="workout-name" aria-label="Workout name" value={w.name} onInput={(e) => { const v = e.currentTarget.value; update((x) => ({ ...x, name: v })); }} />
        <button class="btn primary small-btn" disabled={saving} onClick={finish}>{saving ? 'Saving…' : 'Finish'}</button>
      </header>
      <div class="overlay-body">
        <div class="stat-row live">
          <button class="stat-edit" aria-label="Change workout length" onClick={() => {
            // Forgot to start (or finish) on time: set how long it's been; the start time moves back.
            const m = askMinutes(totals.durationSec, 'How long have you been working out? (minutes)');
            if (m != null) update((x) => ({ ...x, start_time: new Date(Date.now() - m * 60_000).toISOString() }));
          }}><span>Duration</span><strong class="dur">{formatDuration(totals.durationSec)}</strong></button>
          <div><span>Volume</span><strong>{fmt(totals.volume)} lb</strong></div>
          <div><span>Sets</span><strong>{totals.sets}</strong></div>
        </div>

        {shortNight && <p class="card sleep-note">Short sleep last night ({sleepLabel(shortNight.asleep_min)}). Hold your weights today instead of pushing for more.</p>}

        <BodyMap progress={muscleProgress(w, exMap)} />

        {prep && <PrepCard title="Warm-up" items={prep.warm} done={prepDone('w')} onToggle={(id, on) => togglePrep('w', id, on)} startOpen={!w.exercises.some((e) => e.sets.some((s) => s.completed))} />}

        {w.exercises.length === 0 && <p class="muted center">Add your first exercise.</p>}

        {w.exercises.map((ex, ei) => {
          const info = exMap.get(ex.exercise_id);
          const prev = previousSets(ex.exercise_id, history);
          let normalNo = 0;
          return (
            <div class="card ex-card" key={`${ex.exercise_id}-${ei}`}>
              <div class="ex-head">
                <h2 class="clip ex-name"><button class="ex-name-btn" onClick={() => setHistoryFor(ex.exercise_id)} aria-label={`${info?.name ?? 'Exercise'} history`}>{info?.name ?? 'Unknown exercise'}</button></h2>
                <button class="chip ex-chip" onClick={() => setReplacing(ei)} aria-label={`Replace ${info?.name ?? 'exercise'}`}>⇄ Replace</button>
                <button class="icon-btn small more-btn" aria-label="Exercise options" onClick={() => setMenu(ei)}>⋯</button>
              </div>
              {(() => {
                const ramp = prep ? rampFor(prep, w.exercises.map((x) => exMap.get(x.exercise_id)?.name ?? ''), ei) : null;
                if (!ramp) return null;
                const first = ex.sets.find((s) => s.type !== 'W');
                const working = first?.weight_lb ?? (prev.find((p) => p.type !== 'W')?.weight_lb ?? null);
                return <RampHint ramp={ramp} working={working} done={ex.ramp_done ?? []}
                  onToggle={(i) => update((x) => { const e = x.exercises[ei]!; const d = e.ramp_done ?? []; e.ramp_done = d.includes(i) ? d.filter((n) => n !== i) : [...d, i]; return x; })} />;
              })()}
              <div class="ex-chips">
                <label class="chip ex-chip">
                  <span aria-hidden="true">⏱</span> Rest {restLabel(ex.rest_sec)}
                  <select aria-label="Rest timer" value={String(ex.rest_sec)} onChange={(e) => exerciseAction(ei, `rest:${e.currentTarget.value}`)}>
                    {REST_OPTIONS.map((s) => <option key={s} value={String(s)}>{restLabel(s)}</option>)}
                  </select>
                </label>
                {ex.note === '' && <button class="chip ex-chip" onClick={() => exerciseAction(ei, 'note')}>✎ Note</button>}
                {info?.primary.length ? <small class="muted">{info.primary.join(', ')}</small> : null}
              </div>
              {info?.notes ? (
                <div class="pinned-note">
                  <span aria-hidden="true">📌</span>
                  <p>{info.notes}</p>
                  <button class="btn link small-link" onClick={() => void setPinned(info, '')}>Resolve</button>
                </div>
              ) : null}
              {ex.note !== '' && (
                <div class="ex-note-row">
                  <textarea class="ex-note" rows={1} placeholder="Note" value={ex.note.trim() ? ex.note : ''}
                    onInput={(e) => { const v = e.currentTarget.value; update((x) => { x.exercises[ei]!.note = v; return x; }); }} />
                  {info && ex.note.trim() && ex.note.trim() !== info.notes && (
                    <button class="chip ex-chip" title="Keep this note on every workout until resolved" onClick={() => void setPinned(info, ex.note.trim())}>📌 Pin</button>
                  )}
                </div>
              )}
              {ex.why && <p class={`suggest-note ${ex.why.startsWith('↑') ? 'up' : ex.why.startsWith('↩') ? 'back' : ''}`}>{ex.why}</p>}
              <div class="set-grid set-head">
                <span>Set</span><span>Previous</span><span>lb</span><span>Reps</span><span aria-label="Done">✓</span>
              </div>
              {ex.sets.map((s, si) => {
                if (s.type === 'N') normalNo++;
                const p = prev[si];
                const range = s.rep_min != null || s.rep_max != null
                  ? (s.rep_min === s.rep_max || s.rep_max == null ? `${s.rep_min}` : s.rep_min == null ? `${s.rep_max}` : `${s.rep_min}-${s.rep_max}`)
                  : '';
                return (
                  <SwipeDelete key={s.id} class={`set-grid set-row ${s.completed ? 'done' : ''} ${s.completed && s.pr ? 'pr' : ''}`} onDelete={() => deleteSet(ei, si)}>
                    <select class={`set-type t-${s.type}`} aria-label="Set type" value={s.type}
                      onChange={(e) => {
                        const v = e.currentTarget.value;
                        if (v === 'del') deleteSet(ei, si);
                        else patchSet(ei, si, { type: v as SetType });
                      }}>
                      <option value="W">W</option>
                      <option value="N">{s.type === 'N' ? normalNo : 'N'}</option>
                      <option value="F">F</option>
                      <option value="del">Delete set</option>
                    </select>
                    <button class="prev" disabled={!p} onClick={() => p && patchSet(ei, si, { weight_lb: p.weight_lb, reps: p.reps })}>
                      {p ? `${p.weight_lb != null ? fmt(p.weight_lb, 1) : 'BW'} × ${p.reps ?? 0}` : '–'}
                    </button>
                    <NumInput aria-label="Weight lb" placeholder={p?.weight_lb != null ? String(p.weight_lb) : p ? 'BW' : ''}
                      class={s.suggested ? 'suggested' : ''} title={s.suggested ? 'Suggested increase: you hit the top of the rep range last time' : undefined}
                      value={s.weight_lb} onValue={(v) => patchSet(ei, si, { weight_lb: v, suggested: false })} />
                    <NumInput decimal={false} aria-label="Reps" placeholder={range || (p?.reps != null ? String(p.reps) : '')}
                      value={s.reps} onValue={(v) => patchSet(ei, si, { reps: v })} />
                    <button class={`check ${s.completed ? 'on' : ''}`} aria-pressed={s.completed} aria-label="Set done" onClick={() => toggleDone(ei, si)}>✓</button>
                  </SwipeDelete>
                );
              })}
              <button class="btn add-set" onClick={() => addSet(ei)}>+ Add set</button>
            </div>
          );
        })}

        <button class="btn primary" onClick={() => setPicking(true)}>+ Add exercise</button>
        {w.exercises.length > 1 && <button class="btn" onClick={() => setReordering(true)}>⇅ Reorder exercises</button>}

        {prep && <PrepCard title="Cool-down" items={prep.cool} done={prepDone('c')} onToggle={(id, on) => togglePrep('c', id, on)} startOpen={false} />}
        <CardioCard muscles={cardioMuscles} done={cardioDone} onToggle={() => togglePrep('x', 'cardio', !cardioDone)} />
        <button class="btn link danger center" onClick={discard}>Discard workout</button>
        <div style={{ height: state.rest ? '128px' : '0' }} />
      </div>

      {state.rest && <RestTimer rest={state.rest} onChange={setRest} />}
      {picking && <ExercisePicker exercises={[...exMap.values()]} onPick={(e) => { known(e); addExercise(e); }} onClose={() => setPicking(false)} />}
      {plates !== undefined && <PlateCalc initial={plates} onClose={() => setPlates(undefined)} />}
      {replacing != null && <ExercisePicker title="Replace with" similarTo={exMap.get(w.exercises[replacing]?.exercise_id ?? '')} exercises={[...exMap.values()]} onPick={(e) => { known(e); replaceExercise(replacing, e); }} onClose={() => setReplacing(null)} />}
      {historyFor && (
        <div class="overlay" role="dialog" aria-modal="true" aria-label="Exercise history">
          <header class="overlay-head">
            <button class="icon-btn" aria-label="Back to workout" onClick={() => setHistoryFor(null)}><IconBack /></button>
            <h1 class="clip grow overlay-h1">{exMap.get(historyFor)?.name ?? 'Exercise'}</h1>
          </header>
          <div class="overlay-body"><ExerciseHistory exerciseId={historyFor} name={exMap.get(historyFor)?.name ?? ""} history={history} /></div>
        </div>
      )}
      {reordering && (
        <ReorderSheet title="Reorder exercises" onClose={() => setReordering(false)}
          items={w.exercises.map((ex, i) => ({ key: `${ex.exercise_id}-${i}`, label: exMap.get(ex.exercise_id)?.name ?? 'Exercise', sub: `${ex.sets.length} set${ex.sets.length === 1 ? '' : 's'}` }))}
          onDone={(order) => update((x) => { x.exercises = order.map((i) => x.exercises[i]!); return x; })} />
      )}
      {menu != null && w.exercises[menu] && (
        <ActionSheet title={exMap.get(w.exercises[menu]!.exercise_id)?.name} onClose={() => setMenu(null)} actions={[
          { label: 'History', onClick: () => setHistoryFor(w.exercises[menu]!.exercise_id) },
          { label: 'Replace exercise', onClick: () => setReplacing(menu) },
          { label: 'Add note', onClick: () => exerciseAction(menu, 'note'), disabled: w.exercises[menu]!.note !== '' },
          { label: 'Plate calculator', onClick: () => exerciseAction(menu, 'plates') },
          { label: 'Reorder exercises', onClick: () => setReordering(true), disabled: w.exercises.length < 2 },
          { label: 'Remove exercise', onClick: () => exerciseAction(menu, 'remove'), danger: true },
        ]} />
      )}
    </div>
  );
}

interface SummaryData {
  workout: Workout;
  prs: Pr[];
  routine: { routine: Routine; done: WorkoutExercise[]; structureChanged: boolean; applied: RoutineUpdate | null } | null;
}

const prValue = (p: Pr, v: number) => (p.kind === 'e1rm' || p.kind === 'weight' ? `${fmt(v, p.kind === 'weight' ? 1 : 0)} lb` : `${fmt(v)} lb`);

function Summary({ data, exMap, onDone }: { data: SummaryData; exMap: Map<string, Exercise>; onDone: () => void }) {
  const { workout, prs } = data;
  const t = workoutTotals(workout);
  const name = (id: string) => exMap.get(id)?.name ?? 'Exercise';
  const [routineResult, setRoutineResult] = useState<RoutineUpdate | null>(data.routine?.applied ?? null);
  const [deciding, setDeciding] = useState(false);
  const needsChoice = !!data.routine?.structureChanged && !routineResult;

  async function decide(keep: boolean) {
    if (!data.routine) return;
    setDeciding(true);
    try {
      const u = updatedRoutine(data.routine.routine, data.routine.done, keep, uuid);
      if (keep || u.weightChanges.length) await saveRoutine(u.routine, data.routine.routine);
      setRoutineResult(u);
      showToast(keep ? `${data.routine.routine.name} updated` : 'Routine kept as it was', 'ok');
    } catch (err) {
      showToast(errorMessage(err), 'error');
    } finally {
      setDeciding(false);
    }
  }

  async function done() {
    if (needsChoice) await decide(false); // leaving without choosing = keep the routine as it was (weights still carry over)
    onDone();
  }

  const byEx = [...new Set(prs.map((p) => p.exercise_id))];
  return (
    <div class="overlay" role="dialog" aria-modal="true" aria-label="Workout summary">
      <div class="overlay-body">
        <h1>Workout saved</h1>
        <p class="muted">{workout.name}</p>
        <div class="stat-row">
          <div><strong>{formatDuration(t.durationSec)}</strong><span>Duration</span></div>
          <div><strong>{fmt(t.volume)}</strong><span>Volume lb</span></div>
          <div><strong>{t.sets}</strong><span>Sets</span></div>
        </div>

        {needsChoice && data.routine && (
          <div class="card routine-choice">
            <h2>You changed {data.routine.routine.name}</h2>
            <p class="muted tiny">
              Today: {data.routine.done.map((e) => name(e.exercise_id)).join(', ')}.<br />
              Routine: {data.routine.routine.items.map((i) => name(i.exercise_id)).join(', ')}.
            </p>
            <div class="btn-row">
              <button class="btn" disabled={deciding} onClick={() => decide(false)}>Discard changes</button>
              <button class="btn primary" disabled={deciding} onClick={() => decide(true)}>Keep changes</button>
            </div>
            <small class="muted">Either way, the weights you checked off become the routine's weights.</small>
          </div>
        )}

        {byEx.length > 0 && (
          <div class="card pr-card">
            <h2>🏆 New records</h2>
            {byEx.map((id) => (
              <div class="pr-ex" key={id}>
                <strong>{name(id)}</strong>
                {prs.filter((p) => p.exercise_id === id).map((p) => (
                  <div class="pr-line" key={p.kind}>
                    <span class="muted">{PR_LABELS[p.kind]}</span>
                    <span>
                      {p.before != null ? <><span class="muted">{prValue(p, p.before)} → </span><strong>{prValue(p, p.after)}</strong> <span class="pr-up">+{p.kind === 'weight' ? fmt(p.after - p.before, 1) : fmt(Math.round(p.after) - Math.round(p.before))}</span></>
                        : <><strong>{prValue(p, p.after)}</strong> <span class="muted">first time</span></>}
                    </span>
                  </div>
                ))}
              </div>
            ))}
            <small class="muted">Est. 1-rep max averages the Epley and Brzycki formulas (sets of 10 reps or fewer). Warm-ups don't count.</small>
          </div>
        )}

        {routineResult && routineResult.weightChanges.length > 0 && (
          <div class="card">
            <h2>Routine weights updated</h2>
            {routineResult.weightChanges.map((c) => (
              <p class="tiny" key={c.exercise_id}><strong>{name(c.exercise_id)}</strong>: {c.from != null ? `${fmt(c.from, 1)} → ` : ''}{fmt(c.to, 1)} lb</p>
            ))}
          </div>
        )}

        <div class="card">
          <h2>Sets per muscle</h2>
          <BodyMap progress={muscleProgress(workout, exMap)} />
          <MuscleBars counts={setsPerMuscle(workout, exMap)} />
          <small class="muted">Completed working sets (warm-ups not counted), by main muscle.</small>
        </div>
        <div class="card">
          {workout.exercises.map((e, i) => {
            const top = Math.max(0, ...e.sets.filter(isWorkingSet).map((s) => s.weight_lb ?? 0));
            return (
              <p key={`${e.exercise_id}-${i}`}>
                <strong>{name(e.exercise_id)}</strong>{top ? <span class="muted"> · max {fmt(top, 1)} lb</span> : null}<br />
                <span class="muted tiny">{e.sets.filter(isWorkingSet).map((s) => `${s.weight_lb != null ? fmt(s.weight_lb, 1) : 'BW'}×${s.reps}`).join(', ') || 'warm-ups only'}</span>
              </p>
            );
          })}
        </div>
        <button class="btn primary" disabled={deciding} onClick={done}>Done</button>
      </div>
    </div>
  );
}

/** Cardio finisher: a suggestion for today with time, rough calories and a reason to do it. */
function CardioCard({ muscles, done, onToggle }: { muscles: string[]; done: boolean; onToggle: () => void }) {
  const d = today();
  const pick = cardioFor(muscles, d);
  const lb = lastWeight()?.weight_lb;
  return (
    <div class={`card cardio-card ${done ? 'done' : ''}`}>
      <div class="card-head">
        <h2>Cardio finisher</h2>
        <span class="muted">{pick.minutes} min</span>
        <button class={`check ${done ? 'on' : ''}`} aria-pressed={done} aria-label="Cardio done" onClick={onToggle}>✓</button>
      </div>
      <p class="cardio-what"><strong>{pick.title}</strong> · {pick.how}{lb ? <span class="muted"> · ~{cardioKcal(pick, lb)} kcal</span> : null}</p>
      <p class="muted no-mb">{pick.why}</p>
      <p class="cardio-fact">💡 {cardioFact(d)}</p>
    </div>
  );
}
