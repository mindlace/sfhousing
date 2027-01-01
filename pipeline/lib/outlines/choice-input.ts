// What `chooseOutlines` needs to know of each group, read from the placed outlines, the survey and
// the lots.
import type { MultiPoly } from '../../geom.js';
import { OUTLINES } from '../../outlines-config.js';
import type { Duck } from '../duck.js';
import { keepEach } from '../kept.js';
import { seenHash, type OutlineAnswer, type SourceOutline } from './answers.js';
import type { ChoiceInput } from './choose.js';
import { medianHeight, type GroupGround } from './ground.js';
import { buildingsOf, type OutlineGroup } from './groups.js';
import { groundInput, groundWork, windowAt, type Survey } from './kept.js';
import type { Placed } from './placing.js';
import { byText, inTileOrder, loadShapes, nearPairs } from './shared-ground.js';
import { extentOf, type Outlines } from './sources.js';

export type Published = (id: string) => SourceOutline;

const push = <K, V>(lists: Map<K, V[]>, key: K, value: V): void => {
  const list = lists.get(key);
  if (list) list.push(value);
  else lists.set(key, [value]);
};

/** The group's City pieces that count: one under smallCityM2 is no outline of a building. */
const largeOf = (g: OutlineGroup, city: Outlines): string[] =>
  g.city.filter((id) => city.get(id)!.areaM2 >= OUTLINES.smallCityM2);

/** The ground of every group with an Overture outline and a City one that counts. */
async function groundByGroup(
  { lidar, keeper, code }: Survey,
  { groups, common, ...placed }: Placed,
  city: Outlines
): Promise<Map<number, GroupGround>> {
  const both = groups.filter((g) => g.overture.length > 0 && largeOf(g, city).length > 0);
  // the City's pieces of any other group with an Overture outline draw nothing
  const isDrawn = new Set(both.concat(groups.filter((g) => g.overture.length === 0)));
  const groupOf = new Map<string, OutlineGroup>();
  for (const g of groups) for (const id of [...g.overture, ...g.city]) groupOf.set(id, g);
  // ground of the City's here that another group's Overture outline has, and the reverse
  const foreign = new Map<OutlineGroup, { city: Set<string>; overture: Set<string> }>();
  const foreignOf = (g: OutlineGroup) => {
    let held = foreign.get(g);
    if (!held) foreign.set(g, (held = { city: new Set(), overture: new Set() }));
    return held;
  };
  for (const pair of common) {
    const [o, c] = [groupOf.get(pair.overture)!, groupOf.get(pair.city)!];
    if (o === c) continue;
    if (isDrawn.has(c)) foreignOf(o).city.add(pair.city);
    foreignOf(c).overture.add(pair.overture);
  }
  const shapes = (side: 'city' | 'overture', ids: Iterable<string>): MultiPoly[] =>
    [...ids].map((id) => placed[side].get(id)!);
  function* items() {
    for (const g of inTileOrder(both, (g) => placed.overture.get(g.overture[0])!)) {
      const own = { city: shapes('city', g.city), overture: shapes('overture', g.overture) };
      const { city, overture } = foreignOf(g);
      const others = { city: shapes('city', city), overture: shapes('overture', overture) };
      yield { id: g.overture[0], input: groundInput(lidar, own, others) };
    }
  }
  const made = await keepEach(keeper, {
    ...{ step: 'outline-ground', code, items: items(), work: groundWork(lidar) }
  });
  return new Map(both.map((g) => [g.id, made.read(g.overture[0])]));
}

/** `buildingsOf` for the groups with several City pieces, by their main lots and who touches. */
async function buildingsByGroup(
  db: Duck,
  { groups, city: placed }: Placed,
  city: Outlines,
  sharedOf: (cityId: string) => number
): Promise<ChoiceInput['buildings']> {
  const groupOf = new Map<string, number>();
  for (const g of groups) if (g.city.length > 1) for (const id of g.city) groupOf.set(id, g.id);
  const ids = [...groupOf.keys()].sort(byText);
  await loadShapes(
    db,
    'cb_piece',
    ids.map((id) => placed.get(id)!)
  );
  const onLots = await db.all<{ i: number; lot: string; m2: number }>(`
    SELECT p.i, l.id AS lot, ST_Area(ST_Intersection(p.geom, l.geom)) AS m2
    FROM cb_piece p JOIN parcels l ON ST_Intersects(p.geom, l.geom)
    ORDER BY p.i, m2 DESC, lot`);
  const lotOf = new Map<string, string>();
  for (const { i, lot, m2 } of onLots) if (m2 > 0 && !lotOf.has(ids[i])) lotOf.set(ids[i], lot);
  const touching = new Map<number, [string, string][]>();
  for (const { a, b } of await nearPairs(db, 'cb_piece', 'cb_piece', OUTLINES.touchM)) {
    const group = groupOf.get(ids[a])!;
    if (a < b && group === groupOf.get(ids[b])) push(touching, group, [ids[a], ids[b]]);
  }
  await db.run('DROP TABLE cb_piece');
  return (g, acrossLots) =>
    buildingsOf(
      g.city.map((id) => ({
        id,
        areaM2: city.get(id)!.areaM2,
        lot: lotOf.get(id) ?? null,
        sharedM2: sharedOf(id)
      })),
      touching.get(g.id) ?? [],
      acrossLots
    );
}

/** Everything but `answers` is read from the placed outlines. */
export async function choiceInput(
  db: Duck,
  survey: Survey,
  placed: Placed,
  city: Outlines,
  answers: readonly OutlineAnswer[],
  published: { overture: Published; city: Published }
): Promise<ChoiceInput> {
  const groupOf = new Map<string, OutlineGroup>();
  for (const g of placed.groups) for (const id of [...g.overture, ...g.city]) groupOf.set(id, g);
  const sharedM2 = new Map<string, number>();
  for (const { overture, city: piece, m2 } of placed.common) {
    if (groupOf.get(overture) !== groupOf.get(piece)) continue;
    for (const id of [overture, piece]) sharedM2.set(id, (sharedM2.get(id) ?? 0) + m2);
  }
  const sharedOf = (id: string): number => sharedM2.get(id) ?? 0;
  return {
    groups: placed.groups,
    ground: await groundByGroup(survey, placed, city),
    answers,
    seen: (g) => seenHash(g.overture.map(published.overture), largeOf(g, city).map(published.city)),
    buildings: await buildingsByGroup(db, placed, city, sharedOf),
    heightM: (id) => {
      const outline = placed.city.get(id)!;
      return medianHeight(windowAt(survey.lidar, extentOf([outline])), outline);
    },
    mostShared: (g) => [...g.overture].sort((a, b) => sharedOf(b) - sharedOf(a) || byText(a, b))[0],
    cityAreaM2: new Map([...city].map(([id, { areaM2 }]) => [id, areaM2]))
  };
}
