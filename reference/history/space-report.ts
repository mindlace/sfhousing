import { createHash } from 'node:crypto';
import type { DerivedItem } from '../lib/claim';
import { AREA_SIDE_TEXT, parseAreaFigure, type AreaSide } from '../lib/uses';
import { ofFloorArea } from './space-trace';
import { SPACE_QUESTIONS, type SpaceQuestion } from './space';
import { PASSED_BY, type PassedBy } from './space-items';
import type { Support } from './support';
import type { ThingsCounts } from './things';

/** The part of `history`'s report about floor area and use. On neither history key. */

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const spoken = (question: string): string => question.replaceAll('_', ' ');

/** One kind's figures on one side: how many, by support, and those of parking and of no known use. */
export interface AreaRow {
  kind: string;
  /** One of AREA_SIDES, or `officeAllocated`. */
  side: string;
  figures: number;
  support: Record<Support, number>;
  parking: number;
  unknown: number;
}
export interface SpaceReportData {
  areas: AreaRow[];
  /** Each new permit left out as unsure, by permit, with each question judged so, its chance and bar. */
  unsure: UnsureRow[];
}
interface UnsureRow {
  thing: string;
  question: SpaceQuestion;
  chance: number;
  bar: number;
}

/** The figures by kind and side, and the permits `left` out as unsure, a line a question. */
export function spaceReportData(
  figures: Iterable<DerivedItem>,
  left: Iterable<DerivedItem>,
  bars: Record<SpaceQuestion, number | null>
): SpaceReportData {
  const rows = new Map<string, AreaRow>();
  for (const f of figures) {
    if (!ofFloorArea(f)) continue;
    const [, , kind, , side] = f.rule.id.split('/');
    const row = rows.get(`${kind} ${side}`) ?? {
      kind,
      side,
      figures: 0,
      support: { single: 0, corroborated: 0, conflicting: 0 },
      parking: 0,
      unknown: 0
    };
    rows.set(`${kind} ${side}`, row);
    row.figures++;
    row.support[f.values.support as Support]++;
    const use = parseAreaFigure(f.values.figure)?.use;
    if (use === 'parking' || use === 'unknown') row[use]++;
  }

  const unsure = [...left].flatMap((i) =>
    (Object.entries(i.figures) as [SpaceQuestion, number][]).map(([question, chance]) => ({
      thing: `${i.about.type}:${i.about.id}`,
      question,
      chance,
      // A question is unsure only under a bar; with none today, as far from it as can be.
      bar: bars[question] ?? 1
    }))
  );
  return {
    areas: [...rows.values()].sort((a, b) => cmp(a.kind, b.kind) || cmp(a.side, b.side)),
    unsure: unsure.sort((a, b) => cmp(a.thing, b.thing) || cmp(a.question, b.question))
  };
}

type Table = (headers: string[], rows: string[][]) => string[];
const listed = (by: Record<string, number>): string =>
  Object.keys(by)
    .sort(cmp)
    .map((name) => `${name} ${by[name]}`)
    .join('; ') || 'none';

/** How many of the unsure are printed unless all are asked for. */
const NEAREST = 20;
/** Where the unsure are kept, one item a permit. */
const UNSURE_FOLDER = 'reference/data/history/things/unsure/';

/**
 * The rows nearest their bar. Chances have two decimals, so many stand equally near: among those the
 * shown ones are taken by a hash of permit and question, not by the permit's number, which would
 * show the oldest alone; the title says how many the last ones were taken from.
 */
function nearestOf(unsure: UnsureRow[]): { title: string; shown: UnsureRow[] } {
  const ranked = unsure
    .map((row) => ({
      row,
      under: Math.round((row.bar - row.chance) * 1e6) / 1e6,
      hash: createHash('sha256').update(`${row.thing}\n${row.question}`).digest('hex')
    }))
    .sort((a, b) => a.under - b.under || cmp(a.hash, b.hash));
  const shown = ranked.slice(0, NEAREST);
  const last = shown[shown.length - 1].under;
  const asNear = ranked.filter((r) => r.under === last).length;
  const taken = shown.filter((r) => r.under === last).length;
  const from =
    taken === asNear
      ? ''
      : `, ${taken === shown.length ? '' : `${taken} of them `}taken from the ${asNear} at ${last} under it`;
  return {
    title: `The ${shown.length} nearest their bar${from}:`,
    shown: shown.map((r) => r.row)
  };
}

/**
 * The unsure by question and by tenth of the chance, then those nearest their bar and where the rest
 * are; or, `whole`, each of them by permit.
 */
function unsureLines(unsure: UnsureRow[], table: Table, gap: string[], whole: boolean): string[] {
  if (unsure.length === 0) return ['none'];
  const bandOf = (chance: number): number => Math.floor(Math.round(chance * 1000) / 100);
  const taken = unsure.map((u) => bandOf(u.chance));
  const low = taken.reduce((a, b) => Math.min(a, b));
  const high = taken.reduce((a, b) => Math.max(a, b));
  const bands = Array.from({ length: high - low + 1 }, (_, i) => low + i);
  const count = (question: string, band: number): string =>
    String(unsure.filter((u, i) => u.question === question && taken[i] === band).length);
  const rows = (of: UnsureRow[]): string[] =>
    table(
      ['permit', 'question', 'chance', 'bar'],
      of.map((u) => [u.thing, spoken(u.question), String(u.chance), String(u.bar)])
    );
  const nearest = nearestOf(unsure);
  return [
    ...table(
      ['question', ...bands.map((b) => `${b / 10} to ${(b + 1) / 10}`)],
      SPACE_QUESTIONS.filter((q) => unsure.some((u) => u.question === q)).map((q) => [
        spoken(q),
        ...bands.map((b) => count(q, b))
      ])
    ),
    ...gap,
    ...(whole
      ? rows(unsure)
      : [
          nearest.title,
          ...gap,
          ...rows(nearest.shown),
          ...gap,
          `All of them are under ${UNSURE_FOLDER}, and \`history --unsure\` lists them.`
        ])
  ];
}

export function spaceSections(
  counts: ThingsCounts,
  data: SpaceReportData,
  table: Table,
  gap: string[],
  whole = false
): { title: string; body: string[]; note?: string }[] {
  const { space, areaWords } = counts;
  const { placed, undated, noCase } = space.allocations;
  return [
    {
      title: 'Floor area by kind and side',
      body: [
        ...table(
          [
            'kind',
            'side',
            'figures',
            'single',
            'corroborated',
            'conflicting',
            'parking',
            'no known use'
          ],
          data.areas.map((r) => [
            r.kind,
            AREA_SIDE_TEXT[r.side as AreaSide] ?? r.side,
            String(r.figures),
            String(r.support.single),
            String(r.support.corroborated),
            String(r.support.conflicting),
            String(r.parking),
            String(r.unknown)
          ])
        ),
        ...gap,
        `things whose words give a number of square feet: ${areaWords.things}, their numbers ${areaWords.numbers}, with no committed answer ${areaWords.unanswered}`,
        `rows of Planning's areas that are all 0, read as none given: ${space.leftOut.allZero}; areas below zero, left out: ${space.leftOut.negative}`,
        `sizes stated in words on a side the kind has no row for: ${listed(space.noRow)}`,
        `areas about things the history has no resolved item for, by source: ${listed(space.notHeld)}`,
        `entries of the office limit: ${placed} on a case at a day, ${undated} on a case with no day, ${noCase} of a case the history does not hold`
      ],
      note: "Each figure is a size of one use on one side of the work, as a source or a description states it. No figure is a sum. Floor put to another use is counted by its use after the work (converted to), by its use before it (converted from), or in both: the two are never added. A case may cover several buildings, so its sizes are the project's."
    },
    {
      title: 'What permits do to floor area and use',
      body: [
        ...table(
          ['question', 'yes', 'unsure', 'no'],
          SPACE_QUESTIONS.map((q) => {
            const by = space.byChange[q];
            return [spoken(q), String(by.yes), String(by.unsure), String(by.no)];
          })
        ),
        ...gap,
        `permits asked: ${space.asked}, answered ${space.answered}, with no committed answer ${space.unanswered}`,
        `admitted: ${space.admitted.heldBefore} the history held before, ${space.admitted.new} new to it`,
        `new permits left out as unsure: ${space.unsure}`
      ],
      note: 'A permit with no committed answer, or a question with no bar, is in no column of the table.'
    },
    {
      title: 'Claims of floor area and use in no item',
      body:
        Object.keys(space.passedBy).length === 0
          ? ['none']
          : table(
              ['source', 'why', 'claims', 'in words'],
              Object.keys(space.passedBy)
                .sort(cmp)
                .flatMap((source) =>
                  (Object.keys(PASSED_BY) as PassedBy[]).flatMap((why) => {
                    const n = space.passedBy[source][why];
                    return n === undefined ? [] : [[source, why, String(n), PASSED_BY[why]]];
                  })
                )
            ),
      note: 'The claims of the four sources of floor area and use that no item rests on and no list of unused claims names.'
    },
    {
      title: 'Unsure',
      body: unsureLines(data.unsure, table, gap, whole),
      note: 'New permits with no item, not judged to change floor area or use, and each question they may answer yes to.'
    }
  ];
}
