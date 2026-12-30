/**
 * The uses that floor space is split into, one list for the record and the replay. Sizes are gross
 * square feet without parking.
 */

export const USES = [
  'housing',
  'office',
  'retail',
  'hotel',
  'industrial',
  'medical',
  'institutional'
] as const;
export type Use = (typeof USES)[number];
/** A size whose use no source gives. */
export type FloorUse = Use | 'unknown';
export const FLOOR_USES: readonly FloorUse[] = [...USES, 'unknown'];
/** Every use but housing and unknown. */
export const WORK_USES: readonly Use[] = USES.filter((u) => u !== 'housing');

/** Use -> the stem of Planning's `<stem>_exist` and `<stem>_prop`. */
export const PLANNING_COLUMN: Record<Use, string> = {
  housing: 'residential',
  office: 'office',
  retail: 'retail_commercial',
  hotel: 'visitor',
  industrial: 'industrial_pdr',
  medical: 'medical',
  institutional: 'cie'
};

/** What each use holds, in the spec's words: the text the questions give Jev. */
export const USE_HOLDS: Record<Use, string> = {
  housing: 'Homes, group housing, residential hotels',
  office: 'Offices',
  retail: 'Shops, restaurants, bars, gyms, personal services',
  hotel: 'Tourist hotels',
  industrial: 'Production, storage, repair, wholesale',
  medical: 'Clinics, medical offices, hospitals',
  institutional: 'Schools, museums, churches, arenas, civic buildings'
};

/**
 * What a size measures. `before` and `after` are all the floor of a use, as it stands before the
 * work and after it; `added` and `removed` are floor the work builds and takes away. Floor that
 * goes from one use to another has two sides: `converted` counts it by its use after the work,
 * `converted-from` by its use before. 7,000 square feet of offices made homes may be both
 * `converted` housing and `converted-from` office: one floor, told twice. So nothing adds up two
 * sides, and none of `converted-from` is floor the work made.
 */
export const AREA_SIDES = [
  'before',
  'after',
  'added',
  'removed',
  'converted',
  'converted-from'
] as const;
export type AreaSide = (typeof AREA_SIDES)[number];

/** A side as it is printed beside its use: `converted to` housing, `converted from` office. */
export const AREA_SIDE_TEXT: Record<AreaSide, string> = {
  before: 'before',
  after: 'after',
  added: 'added',
  removed: 'removed',
  converted: 'converted to',
  'converted-from': 'converted from'
};

/** `floorAreaAfter`, `floorAreaConvertedFrom`. */
const sideName = (side: AreaSide): string =>
  `floorArea${side.replace(/(?:^|-)([a-z])/g, (_, first: string) => first.toUpperCase())}`;

/** The history's figure name: `floorAreaAfter:office`, `floorAreaBefore:parking`. */
export function areaFigure(side: AreaSide, use: FloorUse | 'parking'): string {
  return `${sideName(side)}:${use}`;
}

type AreaName = { readonly side: AreaSide; readonly use: FloorUse | 'parking' };
const AREA_NAMES: ReadonlyMap<string, AreaName> = new Map(
  AREA_SIDES.flatMap((side) =>
    [...FLOOR_USES, 'parking' as const].map((use) => [areaFigure(side, use), { side, use }])
  )
);

/** The side and use of an area figure's name; null for any other figure. */
export function parseAreaFigure(name: string): AreaName | null {
  return AREA_NAMES.get(name) ?? null;
}
