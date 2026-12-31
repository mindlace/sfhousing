/** The low and high of one size, by how far off its source has been measured to be, and of a sum. */
import type { Amount, SizeClass, SizeSource, Spread, Spreads } from './form';

/**
 * The sources with a measured spread. A use that is the whole building, or a building that moves
 * whole, takes that building's total (`wholeFrom`), a size read by hand gives its own range, and a
 * form says only that there is no floor.
 */
export type MeasuredSource = Exclude<SizeSource, 'form' | 'one-use' | 'whole-building' | 'by-hand'>;

export const SQUARE_FEET = 10.7639;
/** How many standard errors the middle 80% reaches either way. */
export const REACH = 1.28;

const SHARES: readonly SizeSource[] = ['planning-share', 'planning-share-stated'];
const STATED: readonly SizeSource[] = ['planning', 'roll', 'office-allocation', 'words'];

/** The spread a source has in each class; one alone where it is not measured by class. */
function spreadsOf(source: SizeSource, s: Spreads): Partial<Record<SizeClass, Spread>> {
  const one = (spread: Spread) => ({ 'homes-only': spread, other: spread });
  switch (source) {
    case 'roll':
      return s.roll;
    case 'shape':
      return s.shape;
    case 'footprint':
      return s.footprint;
    case 'planning-share':
      return one(s.share);
    case 'planning-share-stated':
      return one(s.statedShare);
    case 'shape-share':
    case 'footprint-share':
      return one(s.lotShare);
    case 'ground-floor':
      return one(s.groundFloor);
    case 'office-allocation':
      return one(s.allocation);
    case 'words':
      return one(s.added.words);
    case 'stories':
      return one(s.added.stories);
    case 'roll-change':
      return one(s.added.rollChange);
    default:
      return {};
  }
}

/**
 * What a source gives, in square feet that compare with Planning's. A `value` is in square feet but
 * for a shape, which is a volume in cubic metres; of a ground floor it is the footprint, and of a
 * part of a shape or a footprint the part as it is already turned. `by` is
 * the spread of a source that is read of something else than what `spreadsOf` has.
 */
export function squareFeetOf(
  value: number,
  source: MeasuredSource,
  of: SizeClass,
  spreads: Spreads,
  by: Spread | undefined = spreadsOf(source, spreads)[of]
): number {
  if (source === 'shape') return (value * SQUARE_FEET) / spreads.heightPerFloor[of];
  if (source === 'ground-floor') return value * spreads.groundFloor.middle;
  if (source === 'footprint' || source === 'stories' || source === 'roll-change')
    return value / by!.middle;
  return value;
}

/** The low and high of a value before they are rounded. */
function endsOf(
  value: number,
  source: MeasuredSource,
  of: SizeClass,
  spreads: Spreads,
  by: Spread | undefined = spreadsOf(source, spreads)[of]
): [low: number, high: number] {
  if (source === 'planning') {
    const times = Math.exp(REACH * spreads.planning[of].ownError);
    return [value / times, value * times];
  }
  const { low, high } = by!;
  // The one spread that is of the size over what is measured, and not the other way round.
  if (source === 'ground-floor') return [value * low, value * high];
  const measured = source === 'shape' ? squareFeetOf(value, source, of, spreads) : value;
  return [measured / high, measured / low];
}

/**
 * A size with its measured low and high; `value` as in `squareFeetOf`. A stated value and a share
 * stay as given, the rest is whole square feet. The low and high are at least on the next whole
 * square foot either side, so that neither rounding nor a source that leans one way on nearly
 * every building closes the range.
 */
export function amountFrom(o: {
  value: number;
  source: MeasuredSource;
  class: SizeClass;
  spreads: Spreads;
  from: string[];
  by?: Spread;
}): Amount {
  const { value, source, spreads, from } = o;
  if (!(value >= 0) || value === Infinity)
    throw new Error(`${from.join(', ')}: ${value} is no size`);
  const mark = STATED.includes(source) ? 'stated' : 'estimated';
  if (value === 0) return { squareFeet: 0, low: 0, high: 0, mark, source, from };
  const found = squareFeetOf(value, source, o.class, spreads, o.by);
  const asGiven = mark === 'stated' || SHARES.includes(source);
  const squareFeet = asGiven ? value : Math.max(1, Math.round(found));
  const [low, high] = endsOf(value, source, o.class, spreads, o.by);
  return {
    squareFeet,
    low: Math.min(Math.round(low), Math.ceil(squareFeet) - 1),
    high: Math.max(Math.round(high), Math.floor(squareFeet) + 1),
    mark,
    source,
    from
  };
}

/** A total as the size of its one use, or of a building that moves whole: it says what gave it. */
export const wholeFrom = (total: Amount, source: 'one-use' | 'whole-building'): Amount => ({
  ...total,
  source,
  basis: total.basis ?? total.source
});

/**
 * Sizes that err together, as those of one job do, as one: a plain sum. The whole takes the source
 * of its largest part, and that alone says how it leans and whether it may not be there; of parts
 * that differ in that, give `rangeOfSum` the list. Throws on none, which have no source.
 */
export function asOne(amounts: Amount[]): Amount {
  if (amounts.length === 0) throw new Error('no sizes to make one of');
  const add = (of: (a: Amount) => number): number => amounts.reduce((n, a) => n + of(a), 0);
  const [largest] = [...amounts].sort((a, b) => b.squareFeet - a.squareFeet);
  return {
    ...largest,
    squareFeet: add((a) => a.squareFeet),
    low: add((a) => a.low),
    high: add((a) => a.high)
  };
}

/**
 * The size with its low or high moved to each other source whose own range does not touch it, and
 * whether there is one. `others` are the usable sources that were passed over.
 */
export function reach(size: Amount, others: Amount[]): { size: Amount; disagree: boolean } {
  const under = others.filter((o) => o.high < size.low).map((o) => o.squareFeet);
  const over = others.filter((o) => o.low > size.high).map((o) => o.squareFeet);
  return {
    size: { ...size, low: Math.min(size.low, ...under), high: Math.max(size.high, ...over) },
    disagree: under.length + over.length > 0
  };
}

/** The standard error of a middle, over that of a mean, for errors spread as chance spreads them. */
const OF_A_MIDDLE = Math.sqrt(Math.PI / 2);

/**
 * How far all of a source's sizes may be off together, down and up, as shares of them: by what a
 * sum of them was off by where it was measured, which is mostly the large ones, and by how well a
 * middle is known from as many buildings. The two classes are taken together, since a size does
 * not say its class. Planning is what the others are measured against, and shares add up to its
 * figure, so neither has a lean that could be measured.
 */
function leanOf(source: SizeSource, spreads: Spreads): { down: number; up: number } {
  const lean = { down: 0, up: 0 };
  if (SHARES.includes(source)) return lean;
  for (const s of Object.values(spreadsOf(source, spreads))) {
    const error = Math.log(s.high / s.low) / (2 * REACH);
    const known = Math.exp((REACH * OF_A_MIDDLE * error) / Math.sqrt(s.n));
    lean.down = Math.max(lean.down, 1 - s.truthOverSizes / known);
    lean.up = Math.max(lean.up, s.truthOverSizes * known - 1);
  }
  return lean;
}

/** Sources of the floor of a job or a plan, which a low of 0 says may be none. */
const MAY_BE_NONE: readonly SizeSource[] = [
  'planning',
  'words',
  'stories',
  'roll-change',
  'whole-building',
  'by-hand'
];
/**
 * Whether a size may be no floor at all: a building that may not have moved whole, a plan beside
 * another, floor that the cost denies or that another job may have made. The other sizes with a low
 * of 0 are parts of a whole that is right, by a sharing that nobody states: of a case's floor before
 * or a cleared lot over its demolitions, or of what several uses lost over those that grew. Those
 * have a source of a building's, or are an estimate from a figure that is stated.
 */
const mayBeNone = ({ squareFeet, low, source, mark }: Amount): boolean =>
  low === 0 &&
  squareFeet > 0 &&
  MAY_BE_NONE.includes(source) &&
  !(source === 'planning' && mark === 'estimated');

/**
 * A sum of sizes; a list among them is of sizes that err together, as the uses of one building or
 * the parts of one job do. What separate ones are off by is combined as the root of the sum of
 * squares. What a source leans by is added straight, and floor that may not be there goes out of
 * the low whole. No more than all the lows, or all the highs.
 */
export function rangeOfSum(
  amounts: (Amount | Amount[])[],
  spreads: Spreads
): { value: number; low: number; high: number } {
  const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
  const together = amounts.map((a) => (Array.isArray(a) ? a : [a]));
  const all = together.flat();
  const sure = all.filter((a) => !mayBeNone(a));
  const value = sum(all.map((a) => a.squareFeet));
  const leanBy = new Map(all.map(({ source, basis = source }) => [basis, leanOf(basis, spreads)]));
  const leans = (of: Amount[], way: 'down' | 'up'): number =>
    sum(of.map(({ source, basis = source, squareFeet: n }) => n * leanBy.get(basis)![way]));
  const apart = (off: (a: Amount) => number): number =>
    Math.sqrt(sum(together.map((of) => sum(of.map(off)) ** 2)));
  const none = sum(all.map((a) => (mayBeNone(a) ? a.squareFeet : 0)));
  const down = none + leans(sure, 'down') + apart((a) => (mayBeNone(a) ? 0 : a.squareFeet - a.low));
  const up = leans(all, 'up') + apart((a) => a.high - a.squareFeet);
  const low = Math.max(value - down, sum(all.map((a) => a.low)));
  const high = Math.min(value + up, sum(all.map((a) => a.high)));
  return { value: Math.round(value), low: Math.round(low), high: Math.round(high) };
}
