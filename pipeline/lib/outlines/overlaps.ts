// No two chosen outlines on the same ground. The City's outlines are of one map and do not overlap
// there, so their walls stand and Overture's outlines give way.
import { area, intersect, type MultiPoly } from '../../geom.js';
import { OUTLINES } from '../../outlines-config.js';
import type { Duck } from '../duck.js';
import type { Chosen } from './choose.js';
import {
  byText,
  cutAway,
  inTileOrder,
  loadShapes,
  nearPairs,
  sharedPairs,
  type SharedPair
} from './shared-ground.js';

export interface PlacedOutline extends Chosen {
  /** EPSG:7131, placed; null for source `none`. */
  geom: MultiPoly | null;
  /** What it lost to other outlines, strips that were too narrow to stay with it. */
  cutM2: number;
}

/** The lists are sorted by id. */
export interface OverlapReport {
  /** Outlines that lost ground, those then dropped too. */
  cut: number;
  dropped: { bid: string; why: 'cut:rest' | 'cut:open' | 'cut:row' }[];
  /** Overture outlines that lost `cutLookShare` or more to the City's and stay. */
  toLook: { bid: string; cutShare: number }[];
}

export interface OverlapRules {
  /** Pairs of Overture ids that share over overlapMaxM2 as mapped: sorted, joined by `|`. */
  mappedPairs: ReadonlySet<string>;
  /** `builtShare` of an outline. */
  built: (outline: MultiPoly) => Promise<number | null>;
  /**
   * Ids with a fresh answer that keeps Overture's; they are cut but never dropped, unless nothing
   * is left.
   */
  kept: ReadonlySet<string>;
  /** Added City ids whose reason starts 'misplaced'. */
  misplaced: ReadonlySet<string>;
}

/** An outline that is drawn, as it stands so far. */
interface Drawn {
  row: PlacedOutline & { geom: MultiPoly };
  fromOverture: boolean;
  areaM2: number;
  /** [] once it is dropped. */
  geom: MultiPoly;
  dropped: OverlapReport['dropped'][number]['why'] | null;
  /** It lost ground to a City outline. */
  cutByCity: boolean;
}

const lostM2 = (d: Drawn): number => d.areaM2 - area(d.geom);

/**
 * The outlines, in the order they came, without the ground they share. Steps 1 to 6 are those of
 * the plan. The survey is asked only about an Overture outline that lost `cutLookShare` or more or
 * stands in a misplaced row, and never about one that somebody kept.
 */
export async function settleOverlaps(
  db: Duck,
  placed: readonly PlacedOutline[],
  o: OverlapRules
): Promise<{ placed: PlacedOutline[]; report: OverlapReport }> {
  const ids = new Set<string>();
  for (const { bid } of placed) {
    if (ids.has(bid)) throw new Error(`two outlines for ${bid}`);
    ids.add(bid);
  }
  // by id from here on, so that the order they came in changes nothing
  const drawn = placed
    .filter((p): p is Drawn['row'] => p.geom !== null)
    .sort((a, b) => byText(a.bid, b.bid))
    .map((row): Drawn => ({
      row,
      fromOverture: row.source === 'overture',
      areaM2: area(row.geom),
      geom: row.geom,
      dropped: null,
      cutByCity: false
    }));
  const drop = (d: Drawn, why: NonNullable<Drawn['dropped']>): void => {
    d.dropped = why;
  };
  const isKept = (d: Drawn): boolean => o.kept.has(d.row.bid);
  const isOpen = async (d: Drawn): Promise<boolean> => {
    const share = await o.built(d.geom);
    return share !== null && share < OUTLINES.openShare;
  };
  /** Cuts it, and drops it when too little is left. */
  const cut = (d: Drawn, others: readonly MultiPoly[]): void => {
    d.geom = cutAway(d.geom, others, OUTLINES.stripM);
    if (d.geom.length === 0 || (area(d.geom) < OUTLINES.restMinM2 && !isKept(d)))
      drop(d, 'cut:rest');
  };

  await loadShapes(
    db,
    'ov_drawn',
    drawn.map((d) => d.geom)
  );
  const byCity = new Map<Drawn, MultiPoly[]>();
  const sameSource: SharedPair[] = [];
  for (const pair of await sharedPairs(db, 'ov_drawn', 'ov_drawn')) {
    const [a, b] = [drawn[pair.a], drawn[pair.b]];
    if (a.fromOverture === b.fromOverture) sameSource.push(pair);
    else if (pair.m2 > OUTLINES.cutFromM2) {
      const [overture, city] = a.fromOverture ? [a, b] : [b, a];
      byCity.set(overture, [...(byCity.get(overture) ?? []), city.geom]);
    }
  }

  // 1 and 2: Overture gives way to the City
  for (const [d, cities] of byCity) {
    d.cutByCity = true;
    cut(d, cities);
  }

  // 3 and 4: much cut
  const toLook: OverlapReport['toLook'] = [];
  const muchCut = [...byCity.keys()].filter(
    (d) => !d.dropped && !isKept(d) && lostM2(d) / d.areaM2 >= OUTLINES.cutLookShare
  );
  for (const d of inTileOrder(muchCut, (d) => d.geom))
    if (await isOpen(d)) drop(d, 'cut:open');
    else toLook.push({ bid: d.row.bid, cutShare: lostM2(d) / d.areaM2 });

  // 5: the rest of a row that stands beside its place
  const rowEnds = drawn.filter(
    (d) => d.dropped || (!d.fromOverture && d.row.cityIds.some((id) => o.misplaced.has(id)))
  );
  await loadShapes(
    db,
    'ov_row_end',
    rowEnds.map((d) => d.row.geom)
  );
  const besideRow = new Set(
    (await nearPairs(db, 'ov_drawn', 'ov_row_end', OUTLINES.rowGapM)).map(({ a }) => drawn[a])
  );
  const inRow = [...besideRow].filter((d) => d.fromOverture && !d.cutByCity && !isKept(d));
  for (const d of inTileOrder(inRow, (d) => d.geom)) if (await isOpen(d)) drop(d, 'cut:row');

  // 6: two of one source. The larger ones are settled first, and a smaller one loses only what
  // they then still hold.
  const settledAreaM2 = new Map(drawn.map((d) => [d, area(d.geom)]));
  const isLarger = (a: Drawn, b: Drawn): boolean => {
    const byArea = settledAreaM2.get(a)! - settledAreaM2.get(b)!;
    return byArea > 0 || (byArea === 0 && a.row.bid < b.row.bid);
  };
  const byLarger = new Map<Drawn, { larger: Drawn; limitM2: number }[]>();
  for (const pair of sameSource) {
    const [a, b] = [drawn[pair.a], drawn[pair.b]];
    const limitM2 = a.fromOverture ? OUTLINES.overlapMaxM2 : OUTLINES.cutFromM2;
    if (a.dropped || b.dropped || pair.m2 <= limitM2) continue;
    // `drawn` is sorted, so the pair's ids are too
    if (a.fromOverture && o.mappedPairs.has(`${a.row.bid}|${b.row.bid}`)) continue;
    const [larger, smaller] = isLarger(a, b) ? [a, b] : [b, a];
    byLarger.set(smaller, [...(byLarger.get(smaller) ?? []), { larger, limitM2 }]);
  }
  for (const d of [...byLarger.keys()].sort((a, b) => (isLarger(a, b) ? -1 : 1))) {
    const others = byLarger
      .get(d)!
      .filter(
        ({ larger, limitM2 }) => !larger.dropped && area(intersect(larger.geom, d.geom)) > limitM2
      );
    if (others.length > 0)
      cut(
        d,
        others.map(({ larger }) => larger.geom)
      );
  }
  await db.run('DROP TABLE ov_drawn; DROP TABLE ov_row_end');

  const report: OverlapReport = { cut: 0, dropped: [], toLook };
  const settled = new Map<string, PlacedOutline>();
  for (const d of drawn) {
    const { bid } = d.row;
    const cutM2 = d.geom === d.row.geom ? 0 : lostM2(d);
    if (cutM2 > 0) report.cut++;
    if (d.dropped) {
      report.dropped.push({ bid, why: d.dropped });
      settled.set(bid, {
        ...d.row,
        source: 'none',
        why: d.dropped,
        cityIds: [],
        geom: null,
        cutM2
      });
    } else if (cutM2 > 0) settled.set(bid, { ...d.row, geom: d.geom, cutM2 });
  }
  const isDropped = new Set(report.dropped.map(({ bid }) => bid));
  report.toLook = toLook
    .filter(({ bid }) => !isDropped.has(bid))
    .sort((a, b) => byText(a.bid, b.bid));
  return { placed: placed.map((p) => settled.get(p.bid) ?? p), report };
}
