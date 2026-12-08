import { describe, expect, it } from 'vitest';
import { fromServing, gramsPerUnit } from '../../shared/units';

describe('household units', () => {
  it('reads exact grams from the label serving', () => {
    expect(fromServing('2 tbsp (32 g)', 32, 'tbsp')).toBe(16);
    expect(fromServing('1/2 cup', 120, 'cup')).toBe(240);
    expect(fromServing('1 bar (40g)', 40, 'piece')).toBe(40);
    expect(fromServing('30 g (about 2 tbsp)', 30, 'tbsp')).toBe(15);
    expect(fromServing('2 tbsp', 32, 'cup')).toBeNull();
  });
  it('estimates from food type when the label has no match', () => {
    expect(gramsPerUnit({ name: 'Olive oil' }, 'tbsp')).toEqual({ grams: 13.6, exact: false });
    expect(gramsPerUnit({ name: 'Honey' }, 'tbsp')!.grams).toBeCloseTo(20.7, 0);
    expect(gramsPerUnit({ name: 'Almonds' }, 'handful')).toEqual({ grams: 30, exact: false });
    expect(gramsPerUnit({ name: 'Chicken breast' }, 'piece')).toBeNull();
    expect(gramsPerUnit({ name: 'anything' }, 'oz')).toEqual({ grams: 28.35, exact: true });
  });
});
