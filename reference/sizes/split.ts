/** A building's total by use, and which of its uses an occupancy code alone names. */
import type { FloorUse, Use } from '../lib/uses';
import type { Amount, ByUse, Flag, Spreads, ThingSize } from './form';
import { planningOf, type BuildingInputs, type PlanningPart } from './planning';
import { amountFrom, SQUARE_FEET, wholeFrom, type MeasuredSource } from './range';
import { partsOf } from './shares';

/** Words that name a use, in the short forms that forms and descriptions write. */
const NAMES: Record<Use, RegExp> = {
  housing:
    /dwelling|\bdwg|\bd\.?u\.?\b|unit|apartment|\bapts?\b|condo|hous(e|ing)|resid|\bhomes?\b|famil|live.?work|loft|\bs\.?r\.?o\b|dorm|town.?h|bedroom|\bsf[dr]\b/i,
  office: /office|\bofc|\bbank|lending|administrat|workspace|headquarter/i,
  retail:
    /retail|\bshops?\b|\bstores?\b|com+er|\bcom+'?l\b|restaurant|\bcaf[eé]|\bbar\b|\bgym|fitness|health stud|market|grocer|food|bever|salon|merc[ah]|kiosk|\bsales?\b|\bdeli\b|pharmac|service st|filling|gas st|car ?wash|oil change|dealer|laundr|\bspa\b/i,
  hotel: /hotel|motel|\binn\b|guest ?room|hostel|lodging|transient/i,
  industrial:
    /warehou|\bwhse|storage|manufact|industr|\bpdr\b|repair|wholesale|distribut|factory|laborator|\blabs?\b|printing|workshop|plant\b|utilit|pump|maint|equip|sewage|\bshed|bakery|brew|chemical|garment|carbarn|depot|production/i,
  medical: /medic|clinic|hospital|dental|dialysis|health c|surg|nurs(e|ing)|convalesc|doctor/i,
  institutional:
    /school|museum|church|temple|arena|librar|civic|community|child.?care|day.?care|college|universit|theat|recreat|assembl|institut|\bclub|auditor|classroom|jail|fire ?(house|sta)|police|worship|cultural|educat|stadium|convent\b|chapel|synagog|mosque|gallery|sfpd|sffd|social/i
};

/** In a building with homes these are of the homes: their storage, and a repair. */
const OF_HOMES = /storage|repair/gi;

/** The uses that the letter of an occupancy code can stand for, in any year's building code. */
const CODES: Record<string, readonly Use[]> = {
  A: ['institutional', 'retail'],
  B: ['office', 'retail', 'medical', 'industrial'],
  C: ['institutional'],
  E: ['institutional'],
  F: ['industrial'],
  G: ['industrial', 'retail'],
  H: ['industrial'],
  I: ['institutional', 'medical', 'housing'],
  J: ['industrial'],
  L: ['office', 'medical', 'industrial'],
  M: ['retail', 'industrial'],
  R: ['housing', 'hotel'],
  S: ['industrial'],
  U: ['industrial']
};

/**
 * The uses of a building that only an occupancy code names: no word of `texts`, the use its form
 * states and the descriptions of it and its cases, and none of `sized`, the uses that some figure
 * gives floor or homes. The history lists them, since the code S-2 is the garage as well as the
 * warehouse.
 */
export function codeOnlyUses(
  uses: Use[],
  o: { codes: string[]; texts: string[]; sized: Use[] }
): Use[] {
  const coded = new Set(o.codes.flatMap((c) => CODES[c.trim()[0]?.toUpperCase()] ?? []));
  const isNamed = (use: Use): boolean =>
    o.texts.some((text) =>
      NAMES[use].test(
        use === 'industrial' && uses.includes('housing') ? text.replace(OF_HOMES, ' ') : text
      )
    );
  return uses.filter((use) => coded.has(use) && !o.sized.includes(use) && !isNamed(use));
}

const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
const entriesOf = (byUse: ByUse): [FloorUse, Amount][] =>
  Object.entries(byUse) as [FloorUse, Amount][];

/** A low and high in whole square feet, on both sides of the size. */
const around = (squareFeet: number, low: number, high: number) => ({
  low: Math.max(0, Math.min(Math.round(low), Math.ceil(squareFeet) - 1)),
  high: Math.max(Math.round(high), Math.floor(squareFeet) + 1)
});

/** A stated figure that was made to fit is no longer what its source states. */
const markOf = (use: Amount, squareFeet: number): Amount['mark'] =>
  Math.abs(squareFeet - use.squareFeet) > 1 ? 'estimated' : use.mark;

/** A use known apart from the total: cut to it, with its low and high, and no higher than it. */
function cutTo(use: Amount, total: Amount): Amount {
  const { squareFeet, low, high } = total;
  if (use.squareFeet < squareFeet) return { ...use, high: Math.min(use.high, high) };
  return { ...use, squareFeet, low, high, mark: markOf(use, squareFeet) };
}

/** `squareFeet` of the total as one use of it, no surer than the total is. */
function partOfTotal(use: Amount, squareFeet: number, total: Amount): Amount {
  const mark = markOf(use, squareFeet);
  if (squareFeet === total.squareFeet) return cutTo({ ...use, squareFeet, mark }, total);
  const [ofUse, ofTotal] = [squareFeet / use.squareFeet, squareFeet / total.squareFeet];
  return {
    ...use,
    squareFeet,
    ...around(
      squareFeet,
      Math.min(use.low * ofUse, total.low * ofTotal),
      Math.max(use.high * ofUse, total.high * ofTotal)
    ),
    mark
  };
}

/** What a total leaves beside the uses that are known, as sure as they and the total are together. */
function restOf(total: Amount, known: Amount[]): Amount | null {
  const squareFeet = total.squareFeet - sum(known.map((a) => a.squareFeet));
  if (known.length === 0) return total;
  // 1 square foot of rounding.
  if (squareFeet <= 1) return null;
  const apart = (of: (a: Amount) => number, others: (a: Amount) => number): number =>
    Math.sqrt(of(total) ** 2 + sum(known.map((a) => others(a) ** 2)));
  const under = (a: Amount): number => a.squareFeet - a.low;
  const over = (a: Amount): number => a.high - a.squareFeet;
  return {
    ...total,
    squareFeet,
    ...around(squareFeet, squareFeet - apart(under, over), squareFeet + apart(over, under)),
    mark: 'estimated',
    from: [...new Set([...total.from, ...known.flatMap((a) => a.from)])]
  };
}

/** Planning's columns of the building. */
function columnUses({ floor, source }: PlanningPart, b: BuildingInputs, spreads: Spreads): ByUse {
  if (!floor) return {};
  return Object.fromEntries(
    Object.entries(floor.byUse).map(([use, value]) => [
      use,
      amountFrom({ value, source, class: b.class, spreads, from: floor.from })
    ])
  );
}

/** The columns, and of the uses they leave what the City's approval and the building's words give. */
function knownUses(columns: ByUse, b: BuildingInputs, spreads: Spreads): ByUse {
  const known = { ...columns };
  const add = (use: Use, value: number, source: MeasuredSource, from: string[]): void => {
    known[use] ??= amountFrom({ value, source, class: b.class, spreads, from });
  };
  if (b.office) add('office', b.office.squareFeet, 'office-allocation', b.office.from);
  for (const use of new Set(b.wordsByUse.map((f) => f.use as Use))) {
    const own = b.wordsByUse.filter((f) => f.use === use);
    add(
      use,
      sum(own.map((f) => f.squareFeet)),
      'words',
      own.map((f) => f.id)
    );
  }
  return known;
}

/** The known uses made to add up to the total, in proportion. */
function inProportion(known: ByUse, total: Amount): ByUse {
  const uses = entriesOf(known);
  const parts = partsOf(
    total.squareFeet,
    uses.map(([, a]) => a.squareFeet)
  );
  return Object.fromEntries(
    uses.flatMap(([use, a], i) => (parts[i] > 0 ? [[use, partOfTotal(a, parts[i], total)]] : []))
  );
}

/**
 * The known uses as they are, and the rest. Where they take up the total or more there is no rest,
 * and they are made to fit, so that none is cut for the place it has in the list.
 */
function besideKnown(known: ByUse, rest: FloorUse, total: Amount): ByUse {
  const amounts = Object.values(known);
  const left = restOf(total, amounts);
  if (!left) return inProportion(known, total);
  const cut = entriesOf(known).map(([use, amount]) => [use, cutTo(amount, total)]);
  return { ...Object.fromEntries(cut), [rest]: left };
}

/** Shops on the ground floor, by the footprint, no more of them than the whole building. */
function groundFloor(b: BuildingInputs, total: Amount, spreads: Spreads): Amount {
  const shops = amountFrom({
    value: b.footprint! * SQUARE_FEET,
    source: 'ground-floor',
    class: b.class,
    spreads,
    from: b.lots.map((lot) => `lot:${lot}`)
  });
  return cutTo({ ...shops, high: Math.min(shops.high, total.squareFeet) }, total);
}

/**
 * The total by use, adding up to it. Planning's columns; else what the City's approval and the
 * words give, with the one use they leave as the rest; else one use, shops on the ground floor
 * under homes, or `unknown`.
 */
export function splitByUse(
  b: BuildingInputs,
  total: Amount,
  spreads: Spreads
): { byUse: ByUse; flags: Flag[] } {
  const flags: Flag[] = b.codeOnly.length > 0 ? ['code-only-use'] : [];
  const planning = planningOf(b, spreads);
  const columns = columnUses(planning, b, spreads);
  const isPlannings = planning.isTotal && total.source === planning.source;
  // A use with no column has no amount in Planning's total: its floor is in the others.
  // A share by what is stated that did not give the total says no more than how the uses compare.
  const isPassedOver = planning.source === 'planning-share-stated' && !isPlannings;
  const isToCompare = planning.unsized.length === 0 && !(isPassedOver && b.uses.length === 1);
  if (planning.floor && (isPlannings || isToCompare))
    return { byUse: inProportion(columns, total), flags };

  // Columns far from what stands say only how the uses compare, and here not all of them have one.
  const known = knownUses(planning.isFar || isPassedOver ? {} : columns, b, spreads);
  const uses = [...new Set<FloorUse>([...b.uses, ...entriesOf(known).map(([use]) => use)])];
  const open = uses.filter((use) => !known[use]);
  if (uses.length === 1) return { byUse: { [uses[0]]: wholeFrom(total, 'one-use') }, flags };
  if (uses.length > 1 && open.length === 0) return { byUse: inProportion(known, total), flags };
  if (open.length === 1) return { byUse: besideKnown(known, open[0], total), flags };
  const isHomesOverShops = [...uses].sort().join() === 'housing,retail';
  if (isHomesOverShops && b.footprint !== null) {
    const shops = groundFloor(b, total, spreads);
    return { byUse: besideKnown({ retail: shops }, 'housing', total), flags };
  }
  return { byUse: besideKnown(known, 'unknown', total), flags };
}

const GARAGE = 'prkng garage';
/**
 * Whether a building or a demolished one is a garage: every use that its form states is one, no use
 * is left to it once those that only a code names are out, and it has no home and no floor of a
 * known use. `formUses` are of the side of the size: proposed for a building, existing for a
 * demolition.
 */
export function isGarage(o: {
  formUses: (string | null)[];
  uses: Use[];
  byUse: ByUse;
  homes: boolean;
}): boolean {
  const stated = o.formUses.filter((use) => use !== null);
  return (
    stated.length > 0 &&
    stated.every((use) => use.startsWith(GARAGE)) &&
    o.uses.length === 0 &&
    !o.homes &&
    Object.keys(o.byUse).every((use) => use === 'unknown')
  );
}

/** The size of a garage: no floor, and what it had is its parking, which is in no total. */
export const asGarage = ({ thing, side, total, parking }: ThingSize): ThingSize => ({
  ...{ thing, side },
  total: {
    ...{ squareFeet: 0, low: 0, high: 0, mark: 'stated', source: 'form' },
    from: [`form:${thing}`]
  },
  ...{ byUse: {}, parking: total ?? parking, flags: [] }
});
