/**
 * The builder's report on a page file: what it holds, how the rules draw it, and its homes by year
 * beside the City's Housing Production list. Homes are counted by `src/lib/history/count.ts` and
 * the looks by `src/lib/history/lots.ts`, so the report and the page count alike.
 */
import { utcParts } from '../../src/lib/fzp/time';
import { homesCounted, type Counted } from '../../src/lib/history/count';
import { dayOfText, type Day } from '../../src/lib/history/days';
import type { CityCount, HistoryFile, Thing } from '../../src/lib/history/file';
import { lotContexts, planHistory, type HistoryPlan } from '../../src/lib/history/lots';
import { LOT_LOOK, SHARED_BUILDING_MARK } from '../../src/lib/map/types';

export interface YearRow {
  year: number;
  /** New buildings' homes completed. */
  completed: number;
  /** Alterations' net homes (the City's list's, where it names them). */
  altered: number;
  /** Demolitions' homes removed. */
  removed: number;
  /** The list's rows of permits the file holds as buildings, and of permits it does not hold that gain. */
  cityNew: number;
  /** The list's rows of permits the file holds as alterations. */
  cityAltered: number;
  /** The list's losses of permits the file holds as demolitions, and of permits it does not hold. */
  cityRemoved: number;
  /** The list's net homes of permits the file does not hold (in cityNew or cityRemoved). */
  cityNotInFile: number;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const yearOf = (day: Day): number => utcParts(day).y;
const kindsOf = (f: HistoryFile): Map<string, Thing> =>
  new Map(f.record.projects.flatMap((p) => p.things.map((t) => [t.id, t] as const)));

/** Completed, altered and removed homes by year, ours beside the City's list's, from 2005. */
export function byYear(
  f: HistoryFile,
  city: Map<string, CityCount>,
  counted: Counted = homesCounted(f)
): YearRow[] {
  const first = yearOf(dayOfText(f.record.rulerStart));
  const last = yearOf(dayOfText(f.record.recordDate));
  const rows = new Map<number, YearRow>();
  for (let year = first; year <= last; year++)
    rows.set(year, {
      year,
      completed: 0,
      altered: 0,
      removed: 0,
      cityNew: 0,
      cityAltered: 0,
      cityRemoved: 0,
      cityNotInFile: 0
    });
  const things = kindsOf(f);
  const kind = (id: string) => things.get(id)?.kind;
  for (const c of counted.completed) {
    const row = rows.get(yearOf(c.day));
    if (!row) continue;
    if (kind(c.thing) === 'alteration') row.altered += c.homes;
    else row.completed += c.homes;
  }
  for (const c of counted.removed) {
    const row = rows.get(yearOf(c.day));
    if (!row) continue;
    if (kind(c.thing) === 'alteration') row.altered -= c.homes;
    else row.removed += c.homes;
  }
  for (const [permit, count] of city) {
    const row = rows.get(yearOf(dayOfText(count.day)));
    if (!row) continue;
    const held = kind(permit);
    if (held === 'building') row.cityNew += count.netHomes;
    else if (held === 'alteration') row.cityAltered += count.netHomes;
    else if (held === 'demolition') row.cityRemoved -= count.netHomes;
    else {
      row.cityNotInFile += count.netHomes;
      if (count.netHomes >= 0) row.cityNew += count.netHomes;
      else row.cityRemoved -= count.netHomes;
    }
  }
  return [...rows.values()];
}

/**
 * The permits whose net homes from the ruler's start to the record's date differ most from the
 * City's list's. A oneBuilding group is one row, under the permit its homes are counted on, against
 * the list's rows of all its permits; a permit the file does not hold counts 0 of ours.
 */
export function largestDifferences(
  f: HistoryFile,
  city: Map<string, CityCount>,
  n: number,
  counted: Counted = homesCounted(f)
): { permit: string; ours: number; city: number }[] {
  const from = dayOfText(f.record.rulerStart);
  const to = dayOfText(f.record.recordDate);
  const within = (day: Day) => day >= from && day <= to;
  const ours = new Map<string, number>();
  const add = (thing: string, homes: number) => ours.set(thing, (ours.get(thing) ?? 0) + homes);
  for (const c of counted.completed) if (within(c.day)) add(c.thing, c.homes);
  for (const c of counted.removed) if (within(c.day)) add(c.thing, -c.homes);
  // Each thing to its row: a oneBuilding group's permit its homes count on, else its first.
  const rowOf = new Map<string, string>();
  for (const t of kindsOf(f).values()) {
    if (t.kind !== 'building' || !t.oneBuilding) continue;
    const group = [t.id, ...t.oneBuilding].sort(cmp);
    const row = group.find((id) => (ours.get(id) ?? 0) !== 0) ?? group[0];
    for (const id of group) rowOf.set(id, row);
  }
  const rows = new Map<string, { ours: number; city: number }>();
  const rowFor = (id: string) => {
    const key = rowOf.get(id) ?? id;
    if (!rows.has(key)) rows.set(key, { ours: 0, city: 0 });
    return rows.get(key)!;
  };
  for (const [id, homes] of ours) rowFor(id).ours += homes;
  for (const [id, count] of city)
    if (within(dayOfText(count.day))) rowFor(id).city += count.netHomes;
  return [...rows]
    .map(([permit, r]) => ({ permit, ours: r.ours, city: r.city }))
    .filter((r) => r.ours !== r.city)
    .sort(
      (a, b) => Math.abs(b.ours - b.city) - Math.abs(a.ours - a.city) || cmp(a.permit, b.permit)
    )
    .slice(0, n);
}

const LOOK_NAMES: Record<number, string> = {
  [LOT_LOOK.before]: 'before',
  [LOT_LOOK.demolition]: 'demolition',
  [LOT_LOOK.cleared]: 'cleared',
  [LOT_LOOK.slab]: 'slab',
  [LOT_LOOK.stalledFloors]: 'stalled floors',
  [LOT_LOOK.unbuilt]: 'unbuilt',
  [LOT_LOOK.tag]: 'tag',
  [LOT_LOOK.mark]: 'mark'
};

function tableOf(head: string[], rows: (string | number)[][]): string {
  const line = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`;
  return [
    line(head),
    line(head.map((_, i) => (i === 0 ? '---' : '---:'))),
    ...rows.map((r) => line(r.map((c) => (typeof c === 'number' ? c.toLocaleString('en-US') : c))))
  ].join('\n');
}

/** The report: things, shapes, shared lots, looks, homes by year and the largest differences. */
export function historyReport(
  f: HistoryFile,
  city: Map<string, CityCount>,
  plan: HistoryPlan = planHistory(f)
): string {
  const counted = homesCounted(f, plan);
  const things = [...kindsOf(f).values()];
  const ofKind = (kind: Thing['kind']) => things.filter((t) => t.kind === kind).length;
  const lots = new Set(things.flatMap((t) => t.lots));
  const shapes = Object.values(f.shapes.buildings);
  const buildingIds = things.filter((t) => t.kind === 'building').map((t) => t.id);
  const lotPlans = [...plan.lots.values()];
  const looks = Object.entries(LOOK_NAMES).map(([kind, name]) => {
    const withLook = lotPlans.map((l) => l.looks.filter((look) => look.kind === Number(kind)));
    return [name, withLook.filter((l) => l.length > 0).length, withLook.flat().length];
  });
  const sharedMarks = lotPlans.flatMap((l) =>
    l.looks.filter((x) => x.markOf === SHARED_BUILDING_MARK)
  );
  const b = plan.buildings;
  const out = [
    '# The page file',
    '',
    `Record date ${f.record.recordDate}; things key ${f.record.source.thingsKey}, projects key ${f.record.source.projectsKey}.`,
    '',
    '## Things',
    '',
    tableOf(
      ['Kind', 'Things'],
      [
        ['building', ofKind('building')],
        [
          'building filed as an alteration',
          things.filter((t) => t.kind === 'building' && t.filedAs === 'alteration').length
        ],
        ['alteration', ofKind('alteration')],
        ['demolition', ofKind('demolition')],
        ['case', ofKind('case')],
        ['Projects', f.record.projects.length],
        ['Lots', lots.size],
        ['Lots with a clearing from images', f.record.lots.length]
      ]
    ),
    '',
    '## Shapes',
    '',
    tableOf(
      ['By', 'Buildings'],
      [
        ...(['survey', 'generator', 'lot'] as const).map((by) => [
          by,
          shapes.filter((s) => s.by === by).length
        ]),
        ['none', buildingIds.filter((id) => !f.shapes.buildings[id]).length]
      ]
    ),
    '',
    '## Shared lots',
    '',
    tableOf(
      ['Lots', 'Count'],
      [
        ['Lots a building shares', [...lotContexts(f).values()].filter((c) => c.shared).length],
        ['Lots with the shared note', lotPlans.filter((l) => l.panelNote === 'shared').length]
      ]
    ),
    '',
    '## Buildings by look',
    '',
    tableOf(
      ['Look', 'Buildings'],
      [
        ['Drawn', b.filter((p) => p.slots.length > 0).length],
        ['A mark (shares its lot)', b.filter((p) => p.shared).length],
        ['Begun', b.filter((p) => p.start !== null).length],
        ['Stalled', b.filter((p) => p.stalled.length > 0).length],
        ['Completed', b.filter((p) => p.completed !== null).length],
        [
          'Never begun nor completed',
          b.filter((p) => p.start === null && p.completed === null).length
        ],
        ['Planning outlines', plan.outlines.length]
      ]
    ),
    '',
    '## Lot looks',
    '',
    tableOf(
      ['Look', 'Lots', 'Looks'],
      [...looks, ['mark of a shared building', '', sharedMarks.length]]
    ),
    '',
    '## Lots by panel note',
    '',
    tableOf(
      ['Note', 'Lots'],
      (['shared', 'next-not-recorded', 'stood-not-recorded', 'not-recorded'] as const).map(
        (note) => [note, lotPlans.filter((l) => l.panelNote === note).length]
      )
    ),
    '',
    '## Homes by year beside the City’s list',
    '',
    'Ours by `count.ts`; the City’s list by permit, its rows of a permit the file does not hold in new (a gain) or removed (a loss) and in the last column.',
    '',
    tableOf(
      [
        'Year',
        'Completed',
        'City new',
        'Altered',
        'City altered',
        'Removed',
        'City removed',
        'City, not in the file'
      ],
      byYear(f, city, counted).map((r) => [
        String(r.year),
        r.completed,
        r.cityNew,
        r.altered,
        r.cityAltered,
        r.removed,
        r.cityRemoved,
        r.cityNotInFile
      ])
    ),
    '',
    '## Largest differences by permit',
    '',
    'Net homes from the ruler’s start to the record’s date.',
    '',
    tableOf(
      ['Permit', 'Ours', 'City', 'Difference'],
      largestDifferences(f, city, 40, counted).map((d) => [
        d.permit,
        d.ours,
        d.city,
        d.ours - d.city
      ])
    ),
    ''
  ];
  return out.join('\n');
}
