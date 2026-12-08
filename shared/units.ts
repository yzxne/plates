// Household amounts (tbsp, cup, handful…) converted to grams.
// Exact when the food's label serving names the unit ("2 tbsp (32 g)" → 16 g per tbsp); otherwise an estimate
// from the food's type: volume × typical density, or a typical handful/piece weight.

export type HouseUnit = 'tsp' | 'tbsp' | 'cup' | 'oz' | 'handful' | 'piece';

export const HOUSE_UNITS: { unit: HouseUnit; label: string }[] = [
  { unit: 'tsp', label: 'tsp' },
  { unit: 'tbsp', label: 'tbsp' },
  { unit: 'cup', label: 'cup' },
  { unit: 'oz', label: 'oz' },
  { unit: 'handful', label: 'handful' },
  { unit: 'piece', label: 'piece' },
];

const ML: Partial<Record<HouseUnit, number>> = { tsp: 4.93, tbsp: 14.79, cup: 236.6 };

const UNIT_WORDS: Record<HouseUnit, string> = {
  tsp: '(?:tsp|teaspoons?)',
  tbsp: '(?:tbsp|tbs|tablespoons?)',
  cup: 'cups?',
  oz: '(?:oz|ounces?)(?!\\s*fl)',
  handful: 'handfuls?',
  piece: '(?:pieces?|pcs?|slices?|strips?|each|items?|cookies?|bars?|eggs?|nuggets?|links?|patt(?:y|ies))',
};

/** Grams per one unit read from a label serving like "2 tbsp (32 g)", "1/2 cup" or "1 bar", or null. */
export function fromServing(servingText: string, gramsPerServing: number | null | undefined, unit: HouseUnit): number | null {
  if (!servingText || !gramsPerServing) return null;
  // The number right before the unit word ("30 g (about 2 tbsp)" → 2), else 1.
  const m = servingText.match(new RegExp(`(?:(\\d+(?:\\.\\d+)?)(?:\\s*/\\s*(\\d+))?\\s*)?\\b${UNIT_WORDS[unit]}\\b`, 'i'));
  if (!m) return null;
  let n = m[1] ? Number(m[1]) : 1;
  if (m[2]) n = n / Number(m[2]); // "1/2 cup"
  return n > 0 ? gramsPerServing / n : null;
}

/** Typical density (g per ml) by food type; water-like foods ≈ 1. */
export function densityFor(name: string): number {
  const n = name.toLowerCase();
  if (/\b(oil|ghee|lard)\b/.test(n)) return 0.92;
  if (/\bbutter\b/.test(n) && !/peanut|almond|nut|seed/.test(n)) return 0.96;
  if (/honey|syrup|molasses|agave/.test(n)) return 1.4;
  if (/jam|jelly|preserves|nutella|peanut butter|almond butter|nut butter|seed butter|hummus/.test(n)) return 1.1;
  if (/protein powder|whey|flour|cocoa|powder|matcha/.test(n)) return 0.5;
  if (/\bsugar\b/.test(n)) return 0.85;
  if (/granola|muesli/.test(n)) return 0.45;
  if (/cereal|flakes|puffs|popcorn|chips|crisps/.test(n)) return 0.15;
  if (/\boats?\b|oatmeal \(dry\)/.test(n)) return 0.35;
  if (/\brice\b|quinoa|pasta|noodles|beans|lentils|oatmeal/.test(n)) return 0.75;
  if (/cheese/.test(n) && /shredded|grated|parmesan/.test(n)) return 0.4;
  if (/nuts?\b|almonds|peanuts|cashews|walnuts|pecans|pistachios|seeds|trail mix/.test(n)) return 0.6;
  if (/berries|blueberr|strawberr|raspberr|grapes|cherries|fruit/.test(n)) return 0.6;
  if (/spinach|lettuce|greens|kale|arugula|salad/.test(n)) return 0.12;
  if (/milk|juice|yogurt|yoghurt|kefir|soup|broth|sauce|dressing|smoothie|shake|coffee|tea|water|soda/.test(n)) return 1.03;
  return 1;
}

/** Typical weight of a handful by food type. */
function handfulFor(name: string): number {
  const n = name.toLowerCase();
  if (/spinach|lettuce|greens|kale|arugula|salad/.test(n)) return 15;
  if (/chips|crisps|popcorn|pretzels|cereal|puffs/.test(n)) return 20;
  if (/berries|blueberr|strawberr|raspberr|grapes|cherries|tomatoes/.test(n)) return 60;
  if (/cheese/.test(n)) return 30;
  return 30; // nuts, seeds, trail mix, candy, granola
}

export interface UnitGrams { grams: number; exact: boolean }

/** Grams in one of `unit` for this food, or null if it can't be worked out (e.g. "piece" with no label serving). */
export function gramsPerUnit(
  food: { name: string; serving_size?: string; grams_per_serving?: number | null }, unit: HouseUnit,
): UnitGrams | null {
  if (unit === 'oz') return { grams: 28.35, exact: true };
  const label = fromServing(food.serving_size ?? '', food.grams_per_serving, unit);
  if (label) return { grams: label, exact: true };
  if (unit === 'handful') return { grams: handfulFor(food.name), exact: false };
  if (unit === 'piece') return null;
  return { grams: Math.round(ML[unit]! * densityFor(food.name) * 10) / 10, exact: false };
}
