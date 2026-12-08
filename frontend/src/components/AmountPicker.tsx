// Serving-first amount: "1 serving · 52 g" with ½ / 1 / 1½ / 2 / 3 buttons; grams, oz and household units
// (tbsp, cup, handful…) are one tap away. A "serving" is the label serving if the food has one, otherwise your
// usual amount for it. Household units are exact when the label serving names them, otherwise an estimate (≈).
import { useEffect, useState } from 'preact/hooks';
import type { Food } from '../../../shared/nutrition';
import { gramsPerUnit, HOUSE_UNITS, type HouseUnit } from '../../../shared/units';
import { fmt } from '../format';
import { AmountSlider } from './AmountSlider';

const QUICK = [[0.5, '½'], [1, '1'], [1.5, '1½'], [2, '2'], [3, '3']] as const;

type Unit = 'serving' | 'g' | HouseUnit;

/** Slider range per household unit. */
const SLIDE: Record<HouseUnit, { max: number; step: number; marks: readonly (readonly [number, string])[] }> = {
  tsp: { max: 4, step: 0.25, marks: [[0.5, '½'], [1, '1'], [2, '2'], [3, '3']] },
  tbsp: { max: 4, step: 0.25, marks: [[0.5, '½'], [1, '1'], [2, '2'], [3, '3']] },
  cup: { max: 3, step: 0.25, marks: [[0.25, '¼'], [0.5, '½'], [1, '1'], [2, '2']] },
  oz: { max: 16, step: 0.5, marks: [[1, '1'], [4, '4'], [8, '8'], [12, '12']] },
  handful: { max: 3, step: 0.5, marks: [[0.5, '½'], [1, '1'], [2, '2'], [3, '3']] },
  piece: { max: 8, step: 0.5, marks: [[1, '1'], [2, '2'], [4, '4'], [6, '6']] },
};

export function servingGramsFor(food: Food, usual: number): { grams: number; label: string } {
  if (food.grams_per_serving) return { grams: food.grams_per_serving, label: food.serving_size || 'label serving' };
  return { grams: usual, label: 'your usual amount' };
}

export function AmountPicker({ food, usualGrams, initialGrams, onChange, id = 'amount' }: {
  food: Food; usualGrams: number; initialGrams: number; onChange: (grams: number) => void; id?: string;
}) {
  const serving = servingGramsFor(food, usualGrams);
  const house = HOUSE_UNITS.flatMap(({ unit, label }) => {
    const g = gramsPerUnit(food, unit);
    return g ? [{ unit, label, ...g }] : [];
  });
  const per = (u: Unit) => (u === 'serving' ? serving.grams : u === 'g' ? 1 : house.find((h) => h.unit === u)?.grams ?? 1);

  const [unit, setUnit] = useState<Unit>('serving');
  const [text, setText] = useState(() => String(round2(initialGrams / serving.grams)));
  const value = Number(text);
  const grams = value * per(unit);

  useEffect(() => { onChange(grams > 0 ? grams : 0); }, [grams]);

  function switchUnit(u: Unit) {
    if (u === unit) return;
    setText(u === 'g' ? String(Math.round(grams * 10) / 10) : String(round2(grams / per(u))));
    setUnit(u);
  }

  const h = house.find((x) => x.unit === unit);
  return (
    <div class="field amount">
      <label for={id}>Amount</label>
      <div class="with-unit">
        <input id={id} type="text" inputMode="decimal" min="0" step="any" value={text} onInput={(e) => setText(e.currentTarget.value)} />
        <div class="seg">
          <button type="button" class={unit === 'serving' ? 'on' : ''} onClick={() => switchUnit('serving')}>{value === 1 && unit === 'serving' ? 'serving' : 'servings'}</button>
          <button type="button" class={unit === 'g' ? 'on' : ''} onClick={() => switchUnit('g')}>g</button>
        </div>
        <select class={`unit-select ${h ? 'on' : ''}`} aria-label="Other units" value={h ? unit : ''} onChange={(e) => switchUnit((e.currentTarget.value || 'serving') as Unit)}>
          <option value="">More…</option>
          {house.map((x) => <option key={x.unit} value={x.unit}>{x.label}{x.exact ? '' : ' ≈'}</option>)}
        </select>
      </div>
      {unit === 'serving'
        ? <AmountSlider key="srv" label="Servings" value={value} max={3} step={0.05} marks={QUICK} onChange={(n) => setText(String(n))} />
        : unit === 'g'
          ? <AmountSlider key="g" label="Grams" value={value} max={Math.max(100, Math.round(serving.grams * 3))} step={1}
              marks={[1, 2, 3].map((k) => [Math.round(serving.grams * k), `${fmt(serving.grams * k)} g`] as const)} onChange={(n) => setText(String(n))} />
          : <AmountSlider key={unit} label={h?.label ?? unit} value={value} max={SLIDE[unit].max} step={SLIDE[unit].step} marks={SLIDE[unit].marks} onChange={(n) => setText(String(n))} />}
      <small class="muted">
        {unit === 'serving'
          ? <>{grams > 0 ? `${fmt(grams, 1)} g` : '—'} · 1 serving = {fmt(serving.grams, 1)} g ({serving.label})</>
          : unit === 'g'
            ? <>= {grams > 0 ? round2(grams / serving.grams) : 0} serving{round2(grams / serving.grams) === 1 ? '' : 's'}</>
            : <>{grams > 0 ? `${fmt(grams, 1)} g` : '—'} · 1 {h?.label} {h?.exact ? '=' : '≈'} {fmt(h?.grams ?? 0, 1)} g{h?.exact ? '' : ' (typical for this kind of food; weigh it once to be exact)'}</>}
      </small>
    </div>
  );
}

const round2 = (n: number) => Math.round(n * 100) / 100;
