import { cleanSolids, columnsToSolids } from '../geom/clean';
import type { Pt, Ring } from '../geom/frame';
import {
  footprintOf,
  faceProfiles,
  isEdgeJog,
  isFlair,
  isSmallRoofPart,
  roofParts,
  streetDirections
} from '../geom/faces';
import { rasterize, storiesOf } from '../geom/grid';
import {
  simplifyToDetail,
  solidsToMassing,
  STORY_M,
  type Column,
  type Massing
} from '../geom/massing';
import {
  area,
  boundsOf,
  difference,
  inflate,
  intersect,
  polygons,
  region,
  simplify,
  union
} from '../geom/rings';
import { homesWanted, measureReal } from '../judge/fitted';
import type { JudgeRow } from '../judge/forest';
import type { Library } from '../judge/library';
import { foldsFor } from '../judge/run';
import { emptyGuards, scoreRows, type StrategyScore } from '../judge/score';
import { rngFor, type Rng } from '../lib/rng';
import { MEASURES, measureBuilding, measureVector } from '../measures';
import { cutParts } from '../parts/cut';
import type { Part } from '../parts/types';
import type { Population, RealBuilding } from '../population/types';
import { warpColumns, WARP_KEEP_M } from '../strategies/shared';

export type DamageId =
  | 'fill-courts'
  | 'level-roofs'
  | 'push-front'
  | 'other-lot'
  | 'straighten-faces'
  | 'clear-roofs'
  | 'shuffle-parts';

/** The measure `shuffle-parts` is aimed at: the damage leaves with it. */
const SHUFFLE_MEASURE = 'mirrorFit';

/** The damages check 3 runs: shuffle-parts only while mirrorFit is a measure. */
export function damagesFor(measureIds: readonly string[]): readonly DamageId[] {
  const ids: DamageId[] = [
    'fill-courts',
    'level-roofs',
    'push-front',
    'other-lot',
    'straighten-faces',
    'clear-roofs'
  ];
  if (measureIds.includes(SHUFFLE_MEASURE)) ids.push('shuffle-parts');
  return ids;
}
export const DAMAGES: readonly DamageId[] = damagesFor(MEASURES.map((m) => m.id));
/** The shares of a damage's set spoiled in check 3. */
export const DAMAGE_SHARES = [0.25, 0.5, 1] as const;

/** Fronts are pushed this far back from the street. */
const PUSH_M = 3;
/** An open piece smaller than this is a gap between columns, not a court. */
const MIN_COURT_M2 = 4;
/** A court touches the lot's edge when more than this of it lies within 0.05 m of the edge. */
const EDGE_M = 0.05;
const TOUCH_M2 = 0.01;
/** Columns beside a court share an edge with it: found through this inflate. */
const BESIDE_M = 0.1;
const CRUMB_M2 = 0.01;

const copyRings = (rings: readonly Ring[]): Ring[] =>
  rings.map((ring) => ring.map(([x, y]): Pt => [x, y]));
const built = (c: Column): boolean => storiesOf(c.topM) > 0;
/** Whole stories, kept to the millimetre so 6 × 3.1 is 18.6. */
const storiesHigh = (stories: number): number => Number((stories * STORY_M).toFixed(3));

/** The pieces of a region that are worth a column, each at `topM`. */
const columnsOf = (shape: Ring[], topM: number): Column[] =>
  polygons(shape)
    .filter((rings) => area(rings) >= CRUMB_M2)
    .map((rings) => ({ rings, topM }));

/**
 * Open ground the lot's edge cannot be reached from, raised to the lowest roof beside it. Null
 * when the building has no such court.
 */
function fillCourts(b: RealBuilding): Massing | null {
  const lotRegion = region(b.lot.rings);
  const columns = b.massing.columns;
  const builtShape = union(...columns.filter(built).map((c) => c.rings));
  const open = difference(lotRegion, builtShape);
  const inner = inflate(lotRegion, -EDGE_M);
  const fills: Column[] = [];
  for (const court of polygons(open)) {
    if (area(court) < MIN_COURT_M2) continue;
    if (area(difference(court, inner)) > TOUCH_M2) continue;
    const grown = inflate(court, BESIDE_M);
    const beside = columns.filter((c) => built(c) && area(intersect(grown, c.rings)) > TOUCH_M2);
    if (!beside.length) continue;
    fills.push({ rings: court, topM: Math.min(...beside.map((c) => c.topM)) });
  }
  if (!fills.length) return null;
  const filled = union(...fills.map((f) => f.rings));
  // low columns (under one story) inside a court give it their ground
  const kept = columns.flatMap((c) =>
    built(c)
      ? [{ rings: copyRings(c.rings), topM: c.topM }]
      : columnsOf(difference(c.rings, filled), c.topM)
  );
  return { columns: [...kept, ...fills] };
}

/**
 * Every column at the mean top weighted by its ground, so the floor area moves by under a story
 * of the footprint, rounded to whole stories. Null for a building of one roof level.
 */
function levelRoofs(b: RealBuilding): Massing | null {
  const columns = b.massing.columns;
  // columns under one story (walls, sheds) are no roof level and stay as they are
  const roofs = columns.filter(built);
  if (new Set(roofs.map((c) => storiesOf(c.topM))).size <= 1) return null;
  let ground = 0;
  let volume = 0;
  for (const c of roofs) {
    const a = area(c.rings);
    ground += a;
    volume += a * c.topM;
  }
  const topM = storiesHigh(Math.max(1, Math.round(volume / ground / STORY_M)));
  return {
    columns: columns.map((c) => ({ rings: copyRings(c.rings), topM: built(c) ? topM : c.topM }))
  };
}

/** Every column moved 3 m away from the front, into the lot, and clipped to it. */
function pushFront(b: RealBuilding): Massing | null {
  const lotRegion = region(b.lot.rings);
  const columns = b.massing.columns.flatMap((c) =>
    columnsOf(
      intersect(
        c.rings.map((ring) => ring.map(([x, y]): Pt => [x, y + PUSH_M])),
        lotRegion
      ),
      c.topM
    )
  );
  return columns.length ? { columns } : null;
}

/**
 * A library building of another size band warped onto this lot as a refit does (`warpColumns`:
 * the lots' bounding boxes in their frames, 20 m kept true at each edge, the middle stretched),
 * not mirrored, heights kept, clipped to the lot.
 */
function otherLot(b: RealBuilding, library: Library, rng: Rng): Massing | null {
  const others = library.buildings.filter((l) => l.band !== b.band);
  if (!others.length) return null;
  const source = others[Math.floor(rng() * others.length)];
  const columns = warpColumns(source.massing.columns, source.lot, b.lot, WARP_KEEP_M, false);
  return columns.length ? { columns } : null;
}

/** Each column's rings simplified to this, so bays, notches and jogs go. */
export const STRAIGHTEN_M = 2;

/**
 * Each column's rings simplified at 2 m, the columns made disjoint tallest first and clipped to
 * the lot. Null when the footprint has no flair feature and no edge jog.
 */
function straightenFaces(b: RealBuilding): Massing | null {
  const profiles = faceProfiles(footprintOf(b.massing), streetDirections(b.lot));
  if (!profiles.some((p) => p.features.some((f) => isFlair(f) || isEdgeJog(f)))) return null;
  const lotRegion = region(b.lot.rings);
  const byHeight = [...b.massing.columns].sort((p, q) => q.topM - p.topM);
  const columns: Column[] = [];
  let taken: Ring[] = [];
  for (const c of byHeight) {
    const shape = intersect(difference(simplify(c.rings, STRAIGHTEN_M), taken), lotRegion);
    columns.push(...columnsOf(shape, c.topM));
    taken = union(taken, shape);
  }
  return columns.length ? { columns } : null;
}

/**
 * Each column that is a small roof part takes the top of the column it stands on. Null with
 * none.
 */
function clearRoofs(b: RealBuilding): Massing | null {
  const columns = b.massing.columns;
  // roofParts lists columns in order, so each entry is the next column it matches
  const parts = roofParts(b.massing);
  let next = 0;
  const lowered = new Map<number, number>();
  columns.forEach((c, k) => {
    const part = parts[next];
    if (!part || part.topM !== c.topM || part.areaM2 !== area(c.rings)) return;
    next++;
    if (isSmallRoofPart(part)) lowered.set(k, part.underTopM);
  });
  if (!lowered.size) return null;
  return {
    columns: columns.map((c, k) => ({ rings: copyRings(c.rings), topM: lowered.get(k) ?? c.topM }))
  };
}

/** The ground of a part: its cells as 1 m squares, unioned, simplified at 0.25 m. */
function groundOf(part: Part, nx: number, cellM: number): Ring[] {
  const squares = Array.from(part.cells, (k): Ring => {
    const i = k % nx;
    const j = (k - i) / nx;
    const x = i * cellM;
    const y = j * cellM;
    return [
      [x, y],
      [x + cellM, y],
      [x + cellM, y + cellM],
      [x, y + cellM]
    ];
  });
  return simplify(union(squares), 0.25);
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((p, q) => p - q);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Of the cut's repeated parts (two or more of one kind on the same stories), each part's ground
 * moved along x by (rngFor('shuffle', id, k)() - 0.5) times its group's median spacing, clipped
 * to the lot with the other columns' ground taken out. The ground it left drops to the top under
 * it (the base's, else open). Null with no repeated group.
 */
function shuffleParts(b: RealBuilding): Massing | null {
  const detailed = simplifyToDetail(b.massing);
  const grid = rasterize(detailed, b.lot.outer, b.lot.streetSides);
  const cut = cutParts(grid, b.lot);
  const groups = new Map<string, number[]>();
  cut.parts.forEach((p, k) => {
    if (p.change !== 'repeated' || p.floorAreaM2 <= 0) return;
    const key = `${p.kind}:${p.fromStory}:${p.toStory}`;
    groups.set(key, [...(groups.get(key) ?? []), k]);
  });
  const grounds = new Map<number, Ring[]>();
  const shifts = new Map<number, number>();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const found = members.map((k) => ({ k, ground: groundOf(cut.parts[k], grid.nx, grid.cellM) }));
    const middles = found
      .map(({ ground }) => {
        const bounds = boundsOf(ground);
        return (bounds.minX + bounds.maxX) / 2;
      })
      .sort((p, q) => p - q);
    const gaps = middles.slice(1).map((x, i) => x - middles[i]);
    const spacing = median(gaps);
    for (const { k, ground } of found) {
      grounds.set(k, ground);
      shifts.set(k, (rngFor('shuffle', b.id, k)() - 0.5) * spacing);
    }
  }
  if (!grounds.size) return null;
  const lotRegion = region(b.lot.rings);
  const left = union([...grounds.values()].flat());
  const others = b.massing.columns.flatMap((c) => columnsOf(difference(c.rings, left), c.topM));
  const base = cut.parts.filter((p) => p.kind === 'base' && p.floorAreaM2 > 0);
  const baseTopM = base.length ? storiesHigh(Math.max(...base.map((p) => p.toStory))) : 0;
  let occupied = union(...others.map((c) => c.rings));
  const moved: Column[] = [];
  const order = [...grounds.keys()].sort((p, q) => p - q);
  for (const k of order) {
    const part = cut.parts[k];
    const shifted = grounds
      .get(k)!
      .map((ring) => ring.map(([x, y]): Pt => [x + shifts.get(k)!, y]));
    const shape = difference(intersect(shifted, lotRegion), occupied);
    moved.push(...columnsOf(shape, storiesHigh(part.toStory)));
    occupied = union(occupied, shape);
  }
  const dropped = baseTopM > 0 ? columnsOf(difference(left, occupied), baseTopM) : [];
  const columns = [...others, ...dropped, ...moved];
  return columns.length ? { columns } : null;
}

/**
 * A real building spoiled in a known way, at the detail level it is kept at, in its lot's frame.
 * Null when the damage changes nothing (no court, one roof level, nothing left on the lot). The
 * building and the library are frozen and left as they are.
 */
export function damage(id: DamageId, b: RealBuilding, library: Library, rng: Rng): Massing | null {
  switch (id) {
    case 'fill-courts':
      return fillCourts(b);
    case 'level-roofs':
      return levelRoofs(b);
    case 'push-front':
      return pushFront(b);
    case 'other-lot':
      return otherLot(b, library, rng);
    case 'straighten-faces':
      return straightenFaces(b);
    case 'clear-roofs':
      return clearRoofs(b);
    case 'shuffle-parts':
      return shuffleParts(b);
  }
}

/**
 * A massing through the path every simulated building takes: solids, the shared tidy, height
 * field, detail level.
 */
export function asSimulated(m: Massing, lot: Ring[]): Massing {
  return simplifyToDetail(solidsToMassing(cleanSolids(columnsToSolids(m), lot)));
}

/** One building a damage changes: its fold's real row and its spoiled twin's measures. */
interface Spoiled {
  b: RealBuilding;
  real: Float64Array;
  spoiled: Float64Array;
  /** Where it falls in the order the shares are taken in. */
  rank: number;
}

interface DamageSet {
  spoiled: Spoiled[];
  failures: Record<string, number>;
  lots: number;
}

const damageSets = new WeakMap<Population, Map<DamageId, DamageSet>>();

/** Each damage's set, measured once per population. */
function damageSet(pop: Population, id: DamageId): DamageSet {
  let byId = damageSets.get(pop);
  if (!byId) {
    byId = new Map();
    damageSets.set(pop, byId);
  }
  const known = byId.get(id);
  if (known) return known;
  const set: DamageSet = { spoiled: [], failures: {}, lots: 0 };
  for (const fold of foldsFor(pop))
    for (const b of fold.hidden) {
      set.lots++;
      const curve = fold.library.floorPerHome;
      let spoiled: Float64Array;
      try {
        const damaged = damage(id, b, fold.library, rngFor('damage', id, b.id));
        if (!damaged) continue;
        spoiled = measureVector(
          measureBuilding(asSimulated(damaged, b.lot.rings), b.lot, homesWanted(b, curve))
        );
      } catch (thrown) {
        const reason = thrown instanceof Error ? thrown.message : String(thrown);
        set.failures[reason] = (set.failures[reason] ?? 0) + 1;
        continue;
      }
      const real = measureVector(measureReal(b, curve));
      set.spoiled.push({ b, real, spoiled, rank: rngFor('damage-share', id, b.id)() });
    }
  byId.set(id, set);
  return set;
}

/**
 * The judge on the buildings a damage changes: each real building beside a twin that is its
 * damaged form for the first `share` of the set (by a stream per building, so a larger share
 * holds the smaller), else the building itself with the same homes. Damage that throws is
 * counted in the guards as the judge's failure and leaves the building out.
 */
export function damagedScore(pop: Population, id: DamageId, share: number): StrategyScore {
  const set = damageSet(pop, id);
  const order = [...set.spoiled].sort((a, b) => a.rank - b.rank || (a.b.id < b.b.id ? -1 : 1));
  const spoiledIds = new Set(order.slice(0, Math.round(share * order.length)).map((s) => s.b.id));
  const rows: JudgeRow[] = [];
  for (const { b, real, spoiled } of set.spoiled) {
    const row = { id: b.id, block: b.lot.block, band: b.band, era: b.era };
    rows.push(
      { ...row, label: 0, x: real },
      { ...row, label: 1, x: spoiledIds.has(b.id) ? spoiled : Float64Array.from(real) }
    );
  }
  const guards = emptyGuards();
  guards.lots = set.lots;
  for (const [reason, n] of Object.entries(set.failures)) {
    guards.invalid += n;
    guards.judgeFailures += n;
    guards.invalidReasons[reason] = n;
  }
  // the buildings the damage leaves as they were
  guards.nothing = set.lots - set.spoiled.length - guards.judgeFailures;
  return scoreRows(pop, rows, { strategy: `${id} at ${share}`, guards });
}
