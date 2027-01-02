/** For tests of what is made from the sources of the sizes: a made history, its rolls and shapes. */
import type { ThingSummary } from '../history/summary';
import type { DerivedItem } from '../lib/claim';
import { areaFigure, type AreaSide, type FloorUse } from '../lib/uses';
import type { EnergyFloor } from './energy';
import type { RollRun, ShapePiece, Spread, Spreads, ThingSize } from './form';
import type { BuildingSources } from './buildings';
import type { Rooms } from './rooms';
import type { SizeSources } from './spreads';

const item = (o: Partial<DerivedItem> & Pick<DerivedItem, 'id' | 'about'>): DerivedItem => ({
  event: 'history-thing',
  figures: {},
  values: {},
  link: null,
  origin: 'derived',
  when: null,
  rawWhen: null,
  implausible: null,
  rule: { id: 'history/thing', version: 1 },
  from: ['made#1'],
  ...o
});

export interface MadeThing {
  key: string;
  values: Record<string, string>;
  days?: Record<string, string>;
  figures?: Record<string, number>;
  /** Figures read from words. */
  words?: [AreaSide, FloorUse | 'parking', number][];
}
export function made({
  key,
  values,
  days = {},
  figures = {},
  words = []
}: MadeThing): ThingSummary {
  const [type, id] = key.split(':');
  const about = { type, id } as DerivedItem['about'];
  const figure = (name: string, value: number, claimed: object): DerivedItem =>
    item({
      id: `figure#${key}:${name}:${value}`,
      about,
      figures: { value },
      values: { figure: name, claimed: JSON.stringify([claimed]) }
    });
  return {
    thing: item({ id: `thing#${key}`, about, values }),
    events: Object.entries(days).map(([event, day]) =>
      item({ id: `event#${key}:${event}`, about, values: { event }, when: { day } })
    ),
    figures: [
      ...Object.entries(figures).map(([name, value]) =>
        figure(name, value, { claim: `datasf-planning-floor-area#${id}:open_date` })
      ),
      ...words.map(([side, use, value]) =>
        figure(areaFigure(side, use), value, { claim: 'made#1', answer: `area-words#${key}#1` })
      )
    ]
  };
}

export const run = (lot: string, floor: number, o: Partial<RollRun> = {}): RollRun => ({
  lot,
  first: 2007,
  last: 2025,
  floor,
  built: 2015,
  builtFirst: 2015,
  stories: 0,
  homes: 0,
  parcels: 1,
  useCodes: {},
  ...o
});
/** Floor by the year built, with as many homes as `homes` gives a year. */
export const byYear = (
  floor: Record<number, number>,
  homes: Record<number, number> = {}
): RollRun['byYear'] =>
  Object.fromEntries(
    Object.entries(floor).map(([year, n]) => [year, { floor: n, homes: homes[Number(year)] ?? 0 }])
  );
export const piece = (lot: string, o: Partial<ShapePiece> = {}): ShapePiece => ({
  lot,
  building: `w-${lot}`,
  volume: 4_000,
  footprint: 500,
  top: 8,
  afterFlight: false,
  ...o
});

export interface MadeBuilding {
  id?: string;
  lots?: string;
  uses?: string;
  state?: string;
  filed?: string;
  /** Null: no source gives it, as of the stories. */
  completed?: string | null;
  stories?: number | null;
  project?: string;
  homes?: number | null;
  words?: MadeThing['words'];
}
export const building = (o: MadeBuilding = {}): [MadeThing, project: string] => [
  {
    key: `permit:${o.id ?? '201301010001'}`,
    values: {
      kind: 'building',
      state: o.state ?? 'delivered',
      lots: o.lots ?? '0001001',
      usesAfter: o.uses ?? 'office,retail'
    },
    days: {
      'permit-filed': o.filed ?? '2013-01-01',
      ...(o.completed === null ? {} : { 'permit-completed': o.completed ?? '2015-06-01' })
    },
    figures: {
      ...(o.stories === null ? {} : { stories: o.stories ?? 2 }),
      ...(o.homes === null ? {} : { homesPermitted: o.homes ?? 0 })
    },
    words: o.words
  },
  o.project ?? 'one'
];
export const planning = (
  figures: Record<string, number>,
  o: { id?: string; project?: string } = {}
): [MadeThing, project: string] => [
  { key: `case:${o.id ?? '2012.0001'}`, values: { kind: 'planning-case' }, figures },
  o.project ?? 'one'
];
export const alteration = (
  o: Partial<MadeThing> & { id: string; lots?: string },
  values: Record<string, string> = {}
): [MadeThing, project: string] => [
  {
    key: `permit:${o.id}`,
    values: {
      kind: 'alteration',
      state: 'delivered',
      lots: o.lots ?? '0002001',
      addsFloorArea: 'yes',
      ...values
    },
    days: { 'permit-filed': '2010-01-01', 'permit-completed': '2012-06-01' },
    ...o
  },
  `job ${o.id}`
];

export const byLot = <T extends { lot: string }>(rows: T[]): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const row of rows) out.set(row.lot, [...(out.get(row.lot) ?? []), row]);
  return out;
};
export function sources(
  members: [MadeThing, string][],
  o: {
    cases?: Record<string, string[]>;
    rolls?: RollRun[];
    shapes?: ShapePiece[];
    energy?: EnergyFloor[];
    costs?: Record<string, number>;
    office?: Record<string, { case?: string; event: string; squareFeet: number }[]>;
  } = {}
): SizeSources {
  const things = new Map(members.map(([t]) => [t.key, made(t)]));
  const projectOf = new Map(members.map(([t, project]) => [t.key, project]));
  /** The alterations of a project are one job. */
  const jobs = new Map<string, string[]>();
  for (const [t, project] of members)
    if (t.values.kind === 'alteration')
      jobs.set(project, [...(jobs.get(project) ?? []), t.key.slice(7)]);
  const projects = [...new Set(projectOf.values())].map((id) =>
    item({
      id: `history#${id}`,
      about: { type: 'project', id },
      event: 'history-project',
      values: {
        ...(jobs.has(id)
          ? { spaceJobs: JSON.stringify([{ permits: jobs.get(id), state: 'delivered' }]) }
          : {}),
        ...(o.office?.[id] ? { officeAllocated: JSON.stringify(o.office[id]) } : {})
      }
    })
  );
  return {
    history: { things, projects, projectOf },
    cases: new Map(Object.entries(o.cases ?? { 'permit:201301010001': ['case:2012.0001'] })),
    rolls: byLot(o.rolls ?? [run('0001001', 11_000)]),
    shapes: byLot(o.shapes ?? [piece('0001001')]),
    energy: byLot(o.energy ?? []),
    costs: new Map(Object.entries(o.costs ?? {})),
    role: (f) => ({ side: f.side, before: null }),
    relation: () => null
  };
}
export const OFFICES = { 'floorAreaAfter:office': 9_000, 'floorAreaAfter:retail': 1_000 };

export const spread = (
  low: number,
  middle: number,
  high: number,
  { n = 100, truthOverSizes = 1 } = {}
): Spread => ({ n, middle, low, high, truthOverSizes });
export const both = <T>(each: T) => ({ 'homes-only': each, other: each });
/** Made, in round numbers. */
export const spreads: Spreads = {
  heightPerFloor: { 'homes-only': 3.4, other: 4 },
  planning: { 'homes-only': { ownError: 0.4 }, other: { ownError: 0.2 } },
  roll: {
    'homes-only': spread(0.5, 0.8, 1.5, { truthOverSizes: 1.25 }),
    other: spread(0.65, 1, 1.25)
  },
  shape: both(spread(0.5, 1, 1.6)),
  footprint: both(spread(0.8, 1.25, 2)),
  share: spread(0.8, 1.1, 1.25, { truthOverSizes: 0.8 }),
  lotShare: spread(0.8, 1.1, 1.25),
  statedShare: spread(0.5, 1.1, 2, { truthOverSizes: 0.8 }),
  housingPerHome: { n: 100, holds: 0.98, low: 300, high: 2_000 },
  costPerFoot: {
    decades: { '2010': { n: 100, holds: 0.98, low: 100, high: 400 } },
    all: { n: 200, holds: 0.98, low: 50, high: 500 }
  },
  groundFloor: spread(0.09, 0.35, 1.04),
  added: {
    words: spread(0.5, 1, 2),
    stories: spread(1, 2.25, 12),
    rollChange: spread(0.98, 1.7, 11.9)
  },
  moved: { rollChange: spread(0.4, 1.05, 2.5) },
  allocation: spread(0.8, 1, 1.25),
  energy: spread(0.8, 1.17, 1.6)
};

/** The sources of the buildings' sizes; `texts`, `codes` and `formUses` are by thing. */
export const buildingSources = (
  members: Parameters<typeof sources>[0],
  o: NonNullable<Parameters<typeof sources>[1]> & {
    rooms?: Record<string, Rooms>;
    repeated?: [string, string][];
    texts?: Record<string, string[]>;
    codes?: Record<string, string[]>;
    formUses?: Record<string, Partial<Record<ThingSize['side'], (string | null)[]>>>;
    usesRead?: string[];
    relation?: BuildingSources['relation'];
    role?: BuildingSources['role'];
  } = {}
): BuildingSources => {
  const from = sources(members, o);
  return {
    ...from,
    role: o.role ?? from.role,
    relation: o.relation ?? from.relation,
    rooms: new Map(Object.entries(o.rooms ?? {})),
    repeated: o.repeated ?? [],
    wordsOf: (key) => ({ texts: o.texts?.[key] ?? [], codes: o.codes?.[key] ?? [] }),
    formUsesOf: (key, side) => o.formUses?.[key]?.[side] ?? [],
    usesRead: new Set(o.usesRead)
  };
};
