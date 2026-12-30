/** `sizes show`: one size, with every source that was considered and why each was passed over. */
import type { ThingSummary } from '../history/summary';
import { buildingInputs, repeatsOf } from './buildings';
import { lotsOf } from './case-of-work';
import { isCostFar, isCostShort } from './cost';
import { filedOn } from './days';
import { runsBefore } from './demolitions';
import type { Amount, ByUse, JobSize, RollRun, Spreads, ThingSize } from './form';
import { planningOf as planningOfJob, wordsOf } from './job-told';
import { keyOf, workOf, type Parts } from './job-work';
import { flagText, noneText, notCountedText, sourceText } from './plain';
import { isOutsideBand, planningOf, type BuildingInputs } from './planning';
import { amountFrom, SQUARE_FEET, squareFeetOf } from './range';
import type { Sizes } from './read';
import { splitByUse } from './split';
import {
  columnsOf,
  completedOn,
  finishedByLot,
  holdersOf,
  isAgreed,
  isTooLow,
  LAST_BEFORE_FLIGHT,
  rollGrowth,
  shapeOf,
  yearIn
} from './spreads';
import type { AllSources } from './step';

/** A source with what it gives, and why it gave the size or did not. */
export interface Considered {
  source: string;
  gives: string;
  why: string;
}

const feet = (n: number): string => Math.round(n).toLocaleString('en-US');
const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
export const amountText = (a: Amount): string =>
  `${feet(a.squareFeet)} (${feet(a.low)} to ${feet(a.high)}), ${a.mark}, ` +
  `${sourceText[a.source]}${a.basis ? `: ${sourceText[a.basis]}` : ''}`;
const usesText = (of: Partial<Record<string, number>>): string =>
  Object.entries(of)
    .map(([use, n]) => `${use} ${feet(n!)}`)
    .join(', ') || 'nothing';
const partsText = (parts: Parts): string =>
  usesText(Object.fromEntries([...parts].map(([use, p]) => [use, p.squareFeet])));
const USED = 'used';
const NOT_FINISHED = 'read only for a finished building';

/** Why Planning's figure is not the building's total. */
function planningWhy(b: BuildingInputs, spreads: Spreads): string {
  const { floor, isMissing, isUnshared, isFar, unsized, flags } = planningOf(b, spreads);
  if (isMissing) return 'its figure is for more homes than the buildings of the history have';
  if (isUnshared) return 'its figure is for several buildings, and nothing tells how to share it';
  if (isFar) return 'far from what stands, by the roll and the shape together';
  if (floor && unsized.includes('housing')) return 'it has no column for the homes';
  if (flags.includes('planning-set-aside')) return 'set aside: no floor, or not of these homes';
  return b.cases.length === 0 ? 'no case of its work' : 'its case gives no floor after the work';
}

/** The sources of a building's total, in the order they are taken. */
export function consideredOf(b: BuildingInputs, size: ThingSize, spreads: Spreads): Considered[] {
  const used = size.total?.source;
  const planning = planningOf(b, spreads);
  const isFinished = b.state === 'delivered';
  const after = `it comes after ${used ? sourceText[used] : 'the others'}`;
  const roll = b.roll;
  const shape = b.volume === null ? null : squareFeetOf(b.volume, 'shape', b.class, spreads);
  const isCertain = roll !== null && shape !== null && isAgreed(roll, shape);
  /** Of a size read off the lot, what speaks against it. */
  const against = (source: 'roll' | 'shape' | 'footprint', value: number): string | null => {
    const amount = amountFrom({ value, source, class: b.class, spreads, from: [b.thing] });
    if (!isCertain && isCostFar(b, amount.squareFeet, spreads))
      return "the permit's cost is far from it, so it is of something else there";
    const housing = splitByUse(b, amount, spreads).byUse.housing?.squareFeet;
    if (source !== 'shape' && isOutsideBand(b, housing, spreads))
      return 'too much or too little housing for its homes';
    return null;
  };
  const words = sum(b.words.map((f) => f.squareFeet));
  const row = (source: string, value: number | null, name: string, why: () => string) => ({
    source,
    gives: value === null ? 'nothing' : feet(value),
    why: used === name ? USED : why()
  });
  const planned = planning.floor;
  return [
    {
      source: 'Planning',
      gives: planned ? usesText(planned.byUse) : 'nothing',
      why:
        used === planning.source && planned
          ? USED
          : planned && planning.isTotal
            ? `a share by the homes or stories stated: ${after}`
            : planningWhy(b, spreads)
    },
    row('words', words || null, 'words', () => {
      if (words === 0) return 'none state its floor';
      return isFinished ? 'read only for its uses, once it is finished' : 'not of all its uses';
    }),
    row('the roll', roll, 'roll', () => {
      if (b.state === 'ended') return 'what stands there is another building';
      if (roll === null) return 'not alone on its lots, or no roll shows it';
      return against('roll', roll) ?? after;
    }),
    row('the shape', shape, 'shape', () => {
      if (!isFinished) return NOT_FINISHED;
      if (b.volume === null) return 'no shape there, or too low for its stories, or built since';
      return against('shape', b.volume) ?? after;
    }),
    row('footprint times stories', b.footprintStories, 'footprint', () => {
      if (!isFinished) return NOT_FINISHED;
      if (b.footprintStories === null) return 'no footprint, or no stories are given';
      if (shape !== null) return 'it goes by the shape where there is one';
      if (isTooLow(b, spreads)) return 'its volume is too low for so many stories';
      return against('footprint', b.footprintStories) ?? after;
    })
  ];
}

const runText = (r: RollRun): string =>
  `${r.lot} ${r.first}-${r.last}: ${feet(r.floor)}, built ${r.built}`;

function consideredOfDemolition(
  key: string,
  size: ThingSize,
  from: AllSources['things']
): Considered[] {
  const s = from.history.things.get(key)!;
  const used = size.total?.source;
  const order = ['planning', 'roll', 'words'];
  const isAfter = (source: string): boolean =>
    used !== undefined && order.indexOf(source) > order.indexOf(used);
  const why = (source: string, other: string): string =>
    used === source ? USED : isAfter(source) ? `it comes after ${sourceText[used!]}` : other;
  const cases = from.cases.get(key) ?? [];
  const completed = completedOn(s);
  const runs = runsBefore(from.rolls, lotsOf(s), completed ? yearIn(completed) : Infinity);
  const words = s.figures.filter(
    (f) =>
      /^floorArea(Before|Removed):/.test(f.values.figure) && !f.values.figure.endsWith(':parking')
  );
  const planned = cases[0] ? columnsOf(from.history.things.get(cases[0])!, 'before') : {};
  return [
    {
      source: 'Planning',
      gives: usesText(planned),
      why: why(
        'planning',
        size.flags.includes('planning-set-aside')
          ? 'set aside: of several works, or of floor that stays'
          : cases.length === 0
            ? 'no case of its work'
            : 'its case gives no floor before the work'
      )
    },
    {
      source: 'the roll',
      gives: runs.map(runText).join('; ') || 'nothing',
      why: why(
        'roll',
        size.flags.includes('lot-shared')
          ? 'another building stood on the lots too'
          : runs.length > 0
            ? 'it shows a building put up since'
            : 'no roll before the work lists floor'
      )
    },
    {
      source: 'words',
      gives: usesText(Object.fromEntries(words.map((f) => [f.values.figure, f.figures.value]))),
      why: why('words', 'none state its floor')
    }
  ];
}

const sizesText = (of: ByUse): string =>
  Object.entries(of)
    .map(([use, a]) => `${use} ${amountText(a)}`)
    .join('; ') || 'nothing';

function consideredOfJob(job: JobSize, from: AllSources['jobs'], spreads: Spreads): Considered[] {
  const { things } = from.history;
  const w = workOf(job.permits, from);
  const { byCase } = holdersOf(from);
  const words = wordsOf(w, from);
  const others = (name: string): string[] =>
    (byCase.get(name) ?? []).filter((key) => !w.keys.includes(key));
  const planning = planningOfJob(w, from, others, words);
  const stories = Math.max(0, ...w.members.map((s) => Number(s.thing.values.storiesAdded ?? 0)));
  const { footprint } = shapeOf(from.shapes, w.lots, LAST_BEFORE_FLIGHT);
  const days = (of: (s: ThingSummary) => string | null): number[] =>
    w.members.flatMap((s) => of(s) ?? []).map(yearIn);
  const [filed, completed] = [days((s) => filedOn(s, 'permit-filed')), days(completedOn)];
  const growth =
    filed.length > 0 && completed.length > 0
      ? rollGrowth(
          { rolls: from.rolls, finished: finishedByLot(things) },
          {
            keys: w.keys,
            lots: w.lots,
            filed: Math.min(...filed),
            completed: Math.max(...completed)
          }
        )
      : null;
  const sources = new Set(
    [
      ...Object.values(job.added),
      ...Object.values(job.removed),
      ...job.moved.flatMap((m) => m.amount ?? [])
    ].map((a) => a.source)
  );
  const cost = Math.max(0, ...w.keys.map((key) => from.costs.get(key) ?? 0));
  const isShort = (value: number, source: 'stories' | 'roll-change'): boolean =>
    isCostShort(
      { cost, summary: w.counted },
      squareFeetOf(value, source, w.class, spreads),
      spreads
    );
  const LATER = 'it comes after the sources before it, or tells of floor they have';
  const measured = (source: 'stories' | 'roll-change', value: number | null, none: string) => ({
    gives: value === null ? 'nothing' : feet(squareFeetOf(value, source, w.class, spreads)),
    why: sources.has(source)
      ? USED
      : value === null
        ? none
        : !w.adds
          ? 'the work adds no floor'
          : isShort(value, source)
            ? "too much floor for the permit's cost"
            : LATER
  });
  const told = (of: Pick<typeof words, 'added' | 'removed' | 'moved'>): string =>
    `added ${partsText(of.added)}; removed ${partsText(of.removed)}; moved ` +
    (of.moved.map((m) => `${m.before} to ${m.after} ${feet(m.squareFeet)}`).join(', ') ||
      'nothing');
  const whole = from.wholeBuilding(w.keys[0]);
  return [
    {
      source: 'Planning',
      gives: planning ? told(planning) : 'nothing',
      why: sources.has('planning')
        ? USED
        : planning === null
          ? 'no case of its work'
          : planning.isAside
            ? 'set aside: of more than the job, no floor, or not what the job does'
            : 'its columns show no change that the job makes'
    },
    {
      source: 'words',
      gives: told(words),
      why: sources.has('words') ? USED : w.figures.length === 0 ? 'none state its floor' : LATER
    },
    {
      source: 'added stories times the footprint',
      ...measured(
        'stories',
        stories > 0 && footprint !== null ? stories * footprint * SQUARE_FEET : null,
        stories > 0 ? 'no footprint there' : 'no stories are added'
      )
    },
    {
      source: 'the change between two rolls',
      ...measured('roll-change', growth, 'no growth on the rolls, or other work there between them')
    },
    {
      source: 'the whole building',
      gives: `the question says ${whole}`,
      why: sources.has('whole-building')
        ? USED
        : !w.changes
          ? 'the permit changes no use'
          : whole === 'no'
            ? 'only a part of the building changes'
            : 'a figure gives the change, or nothing gives the building'
    }
  ];
}

const consideredLines = (of: Considered[]): string[] =>
  of.map((c) => `  ${c.source}: ${c.gives} - ${c.why}`);

/** The lines of one size; null where the thing has none in the sizes. */
export function linesOfSize(key: string, sizes: Sizes, from: AllSources): string[] | null {
  const lines: string[] = [];
  const thing = sizes.things.get(key);
  if (thing) {
    const { total, byUse, parking, sameAs, none, flags, side } = thing;
    const { state, kind } = from.things.history.things.get(key)!.thing.values;
    lines.push(`${key}: ${kind}, ${state}, ${side} the work`);
    if (sameAs) return [...lines, `the floor is counted as ${sameAs}`];
    lines.push(`total: ${total ? amountText(total) : `none: ${noneText[none!]}`}`);
    for (const [use, a] of Object.entries(byUse)) lines.push(`  ${use} ${amountText(a)}`);
    if (parking) lines.push(`parking, in no total: ${amountText(parking)}`);
    for (const flag of flags) lines.push(`flag ${flag}: ${flagText[flag]}`);
    if (total?.source === 'by-hand') lines.push('read by hand, over what the sources give:');
    lines.push('considered, in order:');
    if (side === 'before')
      return [...lines, ...consideredLines(consideredOfDemolition(key, thing, from.things))];
    const { things: own } = from;
    const inputs = buildingInputs(own, sizes.spreads, repeatsOf(own.history.things, own.repeated));
    return [...lines, ...consideredLines(consideredOf(inputs.get(key)!, thing, sizes.spreads))];
  }
  const job = sizes.jobs.find((j) => j.permits.some((id) => keyOf(id) === key));
  if (!job) return null;
  lines.push(`${key}: a job of ${job.permits.join(' ')}, counted ${job.id}, ${job.state}`);
  if (job.notCounted) lines.push(`in no total: ${notCountedText[job.notCounted]}`);
  if (job.none) lines.push(`no size: ${noneText[job.none]}`);
  lines.push(`added: ${sizesText(job.added)}`, `removed: ${sizesText(job.removed)}`);
  for (const m of job.moved)
    lines.push(
      `moved ${m.from} to ${m.to}: ${m.amount ? amountText(m.amount) : `none: ${noneText[m.none!]}`}`
    );
  for (const flag of job.flags) lines.push(`flag ${flag}: ${flagText[flag]}`);
  lines.push('considered, in order:');
  return [...lines, ...consideredLines(consideredOfJob(job, from.jobs, sizes.spreads))];
}
