// Which of the City's and Overture's outlines are of the same building or row, and which City
// pieces of such a group are one building.
import { OUTLINES } from '../../outlines-config.js';
import { UnionFind } from '../../project-records/union-find.js';

/**
 * Overture outlines by City ones of 10 m2 or more: `one` to one, one `split` in several, several
 * that `shared` one, `several` to several. An outline that belongs to none is `overture-only` or
 * `city-only`.
 */
export type GroupKind = 'one' | 'split' | 'shared' | 'several' | 'overture-only' | 'city-only';

export interface OutlineGroup {
  /** The group's place in the list. */
  id: number;
  kind: GroupKind;
  /** Ids, sorted. */
  overture: string[];
  /** Ids, sorted: every piece, those under 10 m2 too. */
  city: string[];
}

export interface OutlineArea {
  id: string;
  areaM2: number;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function kindOf(overture: number, city: number, largeCity: number): GroupKind {
  if (city === 0) return 'overture-only';
  if (overture === 0) return 'city-only';
  if (overture === 1) return largeCity <= 1 ? 'one' : 'split';
  return largeCity <= 1 ? 'shared' : 'several';
}

/**
 * Groups of outlines that belong together, by the ground (`m2`) each pair has in common. Those with
 * an Overture outline come first, by its id. Throws on a pair of an outline that is not given.
 */
export function groupOutlines(
  overture: readonly OutlineArea[],
  city: readonly OutlineArea[],
  common: readonly { overture: string; city: string; m2: number }[]
): OutlineGroup[] {
  const overtureArea = new Map(overture.map((o) => [`o:${o.id}`, o.areaM2]));
  const cityArea = new Map(city.map((c) => [`c:${c.id}`, c.areaM2]));
  const linked = new UnionFind();
  for (const key of overtureArea.keys()) linked.add(key);
  for (const key of cityArea.keys()) linked.add(key);
  for (const pair of common) {
    const [o, c] = [`o:${pair.overture}`, `c:${pair.city}`];
    const [a, b] = [overtureArea.get(o), cityArea.get(c)];
    if (a === undefined || b === undefined)
      throw new Error(`no outline for the pair ${pair.overture}, ${pair.city}`);
    if (pair.m2 > 0 && pair.m2 >= OUTLINES.linkShare * Math.min(a, b)) linked.union(o, c);
  }

  const groups = new Map<string, { overture: string[]; city: string[]; largeCity: number }>();
  const groupOf = (key: string) => {
    const root = linked.find(key);
    let group = groups.get(root);
    if (!group) groups.set(root, (group = { overture: [], city: [], largeCity: 0 }));
    return group;
  };
  // in the order of the ids, so each list and the groups themselves come out sorted
  for (const id of overture.map((o) => o.id).sort(byText)) groupOf(`o:${id}`).overture.push(id);
  for (const id of city.map((c) => c.id).sort(byText)) {
    const group = groupOf(`c:${id}`);
    group.city.push(id);
    if (cityArea.get(`c:${id}`)! >= OUTLINES.smallCityM2) group.largeCity++;
  }
  return [...groups.values()].map((g, id) => ({
    id,
    kind: kindOf(g.overture.length, g.city.length, g.largeCity),
    overture: g.overture,
    city: g.city
  }));
}

export interface CityPiece {
  id: string;
  areaM2: number;
  /** The lot with the most of its ground; null when it stands on none. */
  lot: string | null;
  /** The ground it shares with the group's Overture outline. */
  sharedM2: number;
}

/**
 * City pieces of one group as buildings: joined when they touch and have the same main lot, or both
 * have none. The first shares the most ground with the group's Overture outline; the others follow
 * in that order. A building under smallCityM2 that is not the first is left out. `acrossLots` joins
 * touching pieces whatever their lots. Throws on a pair of a piece that is not given.
 */
export function buildingsOf(
  pieces: readonly CityPiece[],
  touching: readonly (readonly [string, string])[],
  acrossLots = false
): string[][] {
  const byId = new Map(pieces.map((p) => [p.id, p]));
  const joined = new UnionFind();
  for (const id of byId.keys()) joined.add(id);
  for (const [a, b] of touching) {
    const [p, q] = [byId.get(a), byId.get(b)];
    if (!p || !q) throw new Error(`no City piece for the pair ${a}, ${b}`);
    if (acrossLots || p.lot === q.lot) joined.union(a, b);
  }

  const buildings = new Map<string, { ids: string[]; areaM2: number; sharedM2: number }>();
  for (const id of [...byId.keys()].sort(byText)) {
    const root = joined.find(id);
    const { areaM2, sharedM2 } = byId.get(id)!;
    const building = buildings.get(root);
    if (!building) buildings.set(root, { ids: [id], areaM2, sharedM2 });
    else {
      building.ids.push(id);
      building.areaM2 += areaM2;
      building.sharedM2 += sharedM2;
    }
  }
  return [...buildings.values()]
    .sort((a, b) => b.sharedM2 - a.sharedM2 || byText(a.ids[0], b.ids[0]))
    .filter((b, i) => i === 0 || b.areaM2 >= OUTLINES.smallCityM2)
    .map((b) => b.ids);
}
