/**
 * The page file's shapes part: the record joined to a dataset (docs/dev/history-page.md, "The
 * shapes: the page's own" and "Building the file"). Every lot the file names gets its ring, anchor
 * and tile roof; every building (a oneBuilding group once, on its first permit) a shape:
 * - by the survey: alone among the file's buildings on its lots, drawn completed on or before the
 *   survey day, and a tile building on its lots: the tile's rings, unioned per height;
 * - by the generator: otherwise, with homes and stories known, `generateForUnits` on its lots with
 *   the seed `fnv1a32(thing id)`, as the simulation masses a pipeline project;
 * - by the lot: with homes or stories unknown, no lot record or no massing, its lots' rings as a
 *   footprint (top 0, stories 0), never a box with height.
 */
import type { ParcelRecord } from '../../src/lib/data/parcel';
import { fnv1a32, generateForUnits, type TypologyId } from '../../src/lib/generator';
import { FTF_M, GROUND_FTF_M } from '../../src/lib/generator/constants';
import { localFrame } from '../../src/lib/generator/geo';
import { groupHomes, homesBeforeDelivery } from '../../src/lib/history/count';
import { dayOfText, type DayText } from '../../src/lib/history/days';
import type {
  EncodedRing,
  HistoryRecord,
  HistoryShapes,
  NewBuilding
} from '../../src/lib/history/file';
import {
  completionOf,
  mainPermitOf,
  mergeOneBuilding,
  oneBuildingGroup
} from '../../src/lib/history/phases';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '../../src/lib/plan/geometry';
import type { TileParts } from './tiles';

/**
 * The day the tiles' buildings were surveyed: the first day of USGS 3DEP `CA_SanFrancisco_1_B23`'s
 * collection, "spring 2023", by NOAA's record of it (docs/dev/history-page.md, "Building the
 * file"); no end day is given. The earliest day is the safe one: a building finished after the
 * flight would otherwise take the shape of what stood there before.
 */
export const TILE_SURVEY_DAY: DayText = '2023-04-20';

type Shape = HistoryShapes['buildings'][string];

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A [lng, lat] ring as whole decimetres east and north of `anchor`, delta-coded and open. */
export function encodeRing(ring: [number, number][], anchor: [number, number]): EncodedRing {
  const points: [number, number][] = [];
  for (const [lng, lat] of ring) {
    const x = Math.round((lng - anchor[0]) * M_PER_DEG_LNG * 10);
    const y = Math.round((lat - anchor[1]) * M_PER_DEG_LAT * 10);
    const last = points.at(-1);
    if (!last || last[0] !== x || last[1] !== y) points.push([x, y]);
  }
  while (
    points.length > 1 &&
    points[0][0] === points.at(-1)![0] &&
    points[0][1] === points.at(-1)![1]
  )
    points.pop();
  const out: number[] = [];
  let px = 0;
  let py = 0;
  for (const [x, y] of points) {
    out.push(x - px, y - py);
    px = x;
    py = y;
  }
  return out;
}

/** A lot's outer ring, [lng, lat], as the world draws a lot's footprint. */
export function lotRing(rec: ParcelRecord): [number, number][] {
  const frame = localFrame(rec.labelPoint);
  return rec.polygon[0].map(([x, y]) => frame.to(x, y));
}

/** The stories a height stands for, by the generator's floor heights. */
export function storiesOfHeight(topM: number): number {
  return Math.max(1, Math.round((topM - GROUND_FTF_M) / FTF_M) + 1);
}

/** The heights' typology, by `selectTypology`'s story bands (the lot's size not known here). */
function typologyOf(stories: number): TypologyId {
  if (stories >= 13) return 'tower';
  if (stories >= 8) return 'midrise';
  if (stories >= 5) return 'podium';
  if (stories === 4) return 'walkup';
  return 'plex';
}

/** Every lot the file names, sorted: its things' lots and the lots with facts. */
export function lotsOfRecord(r: HistoryRecord): string[] {
  const lots = new Set<string>();
  for (const p of r.projects) for (const t of p.things) for (const lot of t.lots) lots.add(lot);
  for (const l of r.lots) lots.add(l.lot);
  return [...lots].sort(cmp);
}

/** The lots the file names that the dataset has no record of: they get no ring. */
export function lotsWithoutRing(r: HistoryRecord, lots: Map<string, ParcelRecord>): string[] {
  return lotsOfRecord(r).filter((lot) => !lots.has(lot));
}

export interface ShapedBuilding {
  /** The group as one building, under its first permit's id (as `planHistory` draws it). */
  building: NewBuilding;
  group: NewBuilding[];
}

/** Every building of the file, a oneBuilding group once, in the file's order. */
export function buildingsOfRecord(r: HistoryRecord): ShapedBuilding[] {
  const out: ShapedBuilding[] = [];
  for (const p of r.projects) {
    const done = new Set<string>();
    for (const t of p.things) {
      if (t.kind !== 'building' || done.has(t.id)) continue;
      const group = oneBuildingGroup(t, p.things);
      for (const member of group) done.add(member.id);
      out.push({ building: mergeOneBuilding(group, group[0].id), group });
    }
  }
  return out;
}

/** A building's homes for its massing: those counted, else those permitted. */
export function homesOf(group: NewBuilding[]): number | null {
  const counted = groupHomes(group).reduce((sum, c) => sum + c.homes, 0);
  if (counted > 0) return counted;
  return homesBeforeDelivery(mainPermitOf(group));
}

/** The buildings alone among the file's buildings on all their lots. */
function loneBuildings(buildings: ShapedBuilding[]): Set<string> {
  const onLot = new Map<string, Set<string>>();
  for (const { building } of buildings)
    for (const lot of building.lots) {
      const ids = onLot.get(lot) ?? new Set();
      ids.add(building.id);
      onLot.set(lot, ids);
    }
  return new Set(
    buildings
      .filter(({ building }) => building.lots.every((lot) => onLot.get(lot)!.size === 1))
      .map(({ building }) => building.id)
  );
}

function footprintShape(
  b: NewBuilding,
  lots: Map<string, ParcelRecord>,
  anchor: [number, number]
): Shape | null {
  const parts = b.lots
    .filter((lot) => lots.has(lot))
    .map((lot) => ({ ring: encodeRing(lotRing(lots.get(lot)!), anchor), topM: 0 }))
    .filter((p) => p.ring.length >= 6);
  return parts.length > 0 ? { by: 'lot', typology: 'walkup', stories: 0, parts } : null;
}

function shapeOf(
  { building: b, group }: ShapedBuilding,
  lone: boolean,
  lots: Map<string, ParcelRecord>,
  tiles: TileParts,
  surveyDay: number
): Shape | null {
  const anchor = lots.get(b.lots[0])!.labelPoint;
  const completed = completionOf(b);
  const tileParts = b.lots.flatMap((lot) => tiles.get(lot) ?? []);
  if (lone && completed !== null && completed <= surveyDay && tileParts.length > 0) {
    const parts = tileParts
      .map((p) => ({ ring: encodeRing(p.ring, anchor), topM: p.topM }))
      .filter((p) => p.ring.length >= 6);
    if (parts.length > 0) {
      const stories = b.stories ?? storiesOfHeight(Math.max(...parts.map((p) => p.topM)));
      return { by: 'survey', typology: typologyOf(stories), stories, parts };
    }
  }
  const homes = homesOf(group);
  const records = b.lots.filter((lot) => lots.has(lot)).map((lot) => lots.get(lot)!);
  if (homes !== null && homes > 0 && b.stories !== null && b.stories > 0) {
    const massed = generateForUnits(records, homes, b.stories, fnv1a32(b.id), b.stories);
    if (massed !== null) {
      const parts = massed.parts
        .map((p) => ({ ring: encodeRing(p.footprint, anchor), topM: p.topM }))
        .filter((p) => p.ring.length >= 6);
      if (parts.length > 0)
        return { by: 'generator', typology: massed.typology, stories: massed.stories, parts };
    }
  }
  return footprintShape(b, lots, anchor);
}

/** The shapes part of the page file for record `r` on the dataset `version`. */
export function buildShapes(
  r: HistoryRecord,
  lots: Map<string, ParcelRecord>,
  tiles: TileParts,
  version: string,
  surveyDay: DayText = TILE_SURVEY_DAY
): HistoryShapes {
  const shapes: HistoryShapes = {
    datasetVersion: version,
    tileSurveyDay: surveyDay,
    lots: {},
    buildings: {}
  };
  for (const lot of lotsOfRecord(r)) {
    const rec = lots.get(lot);
    if (!rec) continue;
    const ring = encodeRing(lotRing(rec), rec.labelPoint);
    if (ring.length < 6) continue;
    const tops = (tiles.get(lot) ?? []).map((p) => p.topM);
    shapes.lots[lot] = {
      ring,
      anchor: rec.labelPoint,
      tileTopM: tops.length > 0 ? Math.max(...tops) : null
    };
  }
  const buildings = buildingsOfRecord(r);
  const lone = loneBuildings(buildings);
  const day = dayOfText(surveyDay);
  const byId: [string, Shape][] = [];
  for (const shaped of buildings) {
    if (!shapes.lots[shaped.building.lots[0]]) continue;
    const shape = shapeOf(shaped, lone.has(shaped.building.id), lots, tiles, day);
    if (shape) byId.push([shaped.building.id, shape]);
  }
  for (const [id, shape] of byId.sort(([a], [b]) => cmp(a, b))) shapes.buildings[id] = shape;
  return shapes;
}

/** A survey height this many stories from the permit's is listed as far apart. */
export const FAR_APART_STORIES = 3;

export interface HeightBeside {
  id: string;
  /** The permit's stories. */
  stories: number;
  /** The tile's top over the building's lots, metres. */
  tileTopM: number;
  /** The stories that height stands for (`storiesOfHeight`). */
  tileStories: number;
}

/** Each building with stories whose lots hold a tile building, by the survey or after it. */
export function heightsBeside(
  r: HistoryRecord,
  shapes: HistoryShapes
): { survey: HeightBeside[]; afterSurvey: HeightBeside[] } {
  const surveyDay = dayOfText(shapes.tileSurveyDay);
  const survey: HeightBeside[] = [];
  const afterSurvey: HeightBeside[] = [];
  for (const { building: b } of buildingsOfRecord(r)) {
    const tops = b.lots
      .map((lot) => shapes.lots[lot]?.tileTopM ?? null)
      .filter((t): t is number => t !== null);
    if (b.stories === null || b.stories <= 0 || tops.length === 0) continue;
    const tileTopM = Math.max(...tops);
    const row = { id: b.id, stories: b.stories, tileTopM, tileStories: storiesOfHeight(tileTopM) };
    const completed = completionOf(b);
    if (shapes.buildings[b.id]?.by === 'survey') survey.push(row);
    else if (completed !== null && completed > surveyDay) afterSurvey.push(row);
  }
  return { survey, afterSurvey };
}

function table(head: string[], rows: (string | number)[][]): string[] {
  const line = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`;
  return [
    line(head),
    line(head.map((_, i) => (i === 0 ? '---' : '---:'))),
    ...rows.map((row) =>
      line(row.map((c) => (typeof c === 'number' ? c.toLocaleString('en-US') : c)))
    )
  ];
}

const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** The shapes' own report: the survey's heights beside the permits', and the lots with no ring. */
export function shapesReport(
  r: HistoryRecord,
  shapes: HistoryShapes,
  lots: Map<string, ParcelRecord>
): string {
  const { survey, afterSurvey } = heightsBeside(r, shapes);
  const gap = (h: HeightBeside) => h.tileStories - h.stories;
  const far = survey
    .filter((h) => Math.abs(gap(h)) >= FAR_APART_STORIES)
    .sort((a, b) => Math.abs(gap(b)) - Math.abs(gap(a)) || cmp(a.id, b.id));
  const missing = lotsWithoutRing(r, lots);
  const rows = (list: HeightBeside[]) =>
    list.map((h) => [h.id, h.stories, h.tileTopM, h.tileStories, gap(h)]);
  return [
    '## Shapes beside the survey',
    '',
    `Survey day ${shapes.tileSurveyDay}; dataset ${shapes.datasetVersion}. Stories from a height: ${GROUND_FTF_M} m, then ${FTF_M} m a floor.`,
    '',
    ...table(
      ['Buildings', 'Count', 'Median stories, survey less permit'],
      [
        ['Survey shapes with the permit’s stories', survey.length, median(survey.map(gap))],
        [`Of them ${FAR_APART_STORIES} or more stories apart`, far.length, median(far.map(gap))],
        [
          'Completed after the survey, a tile building on their lots',
          afterSurvey.length,
          median(afterSurvey.map(gap))
        ]
      ]
    ),
    '',
    `### Survey shapes ${FAR_APART_STORIES} or more stories from the permit`,
    '',
    ...table(['Building', 'Permit stories', 'Tile top m', 'Tile stories', 'Apart'], rows(far)),
    '',
    `### Lots the file names with no ring in the dataset: ${missing.length}`,
    '',
    missing.length > 0 ? missing.join(', ') : 'None.',
    ''
  ].join('\n');
}
