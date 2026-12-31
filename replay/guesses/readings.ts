/** The two guesses an engine has to beat, made from the record and kept in the shared cache. */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { sharedCache } from '../../pipeline/lib/cache-root';
import { CannotRun } from '../../reference/lib/cannot-run';
import { importsOf } from '../../reference/lib/imports';
import { hashFiles, keyOf } from '../../reference/lib/key';
import { yearOf } from '../lib/days';
import { dataProblems, readData, writeData } from '../lib/files';
import type { Engine, Family, MeasureContext, Reading, ReplayedHistory } from '../lib/form';
import { recordedMarket } from '../market/recorded';
import { COST_INDEX_PATH, FOLDER, readSeries } from '../market/series';
import { measure } from '../measures';
import { yearsOf } from '../measures/ranges';
import type { Runs } from '../score/score';
import { paceModelGuess, paceModelTerms } from './pace-model';
import { workModelCells, workModelTerms } from './work-model';
import { recordYearsGuess } from './years';

export const GUESS_IDS = ['record-years', 'pace-model'] as const;
export type GuessId = (typeof GUESS_IDS)[number];

/** What each guess is, in a line. */
export const GUESS_SAYS: Record<GuessId, string> = {
  'record-years': "each year one of the record's own years, drawn at random",
  'pace-model':
    'from the year before and the change in home price, or for all work space authorised the ' +
    'office vacancy; pace and two irregularity measures'
};

/** Printed beside a guess's score when the guess is the one reported. */
export const GUESS_NOTES: Record<GuessId, NonNullable<Engine['notes']>> = {
  'record-years': {
    concessions: [
      'draws its years from the record it is scored against',
      'is given no start state'
    ],
    setToMatchPace: ["each year's totals are one of the record's own"],
    eventsGiven: ["the events of the record's projects, moved by whole years"]
  },
  'pace-model': {
    concessions: [
      'is fitted on the same years it is scored on',
      'starts from the record of the year before the first',
      'is given no start state'
    ],
    setToMatchPace: [
      "the three terms of each pace line, fitted on the record's yearly totals",
      'the three terms of all work space authorised, fitted the same way'
    ],
    eventsGiven: []
  }
};

/** The year before the window, a market from its January, new each time, and the years guessed. */
function eveOf(repoRoot: string, context: MeasureContext) {
  const eve = yearOf(context.from) - 1;
  const points = readSeries(repoRoot);
  return {
    eve,
    market: () => recordedMarket(points, `${eve}-01`),
    first: context.from.slice(0, 7),
    years: yearsOf(context).length
  };
}

/**
 * What the self-test asks of the guesses: `record-years` on the lines read from the drawn years
 * alone, the flows by year among them, and the pace model on what it covers of `families`. The rest
 * takes longer than all of the self-test. `readings` are the record's, of these families at least.
 */
export interface Flows {
  families: readonly ('pace' | 'work')[];
  readings: Reading[];
}

/** Both guesses, in the order of `GUESS_IDS`: whole, or on the flows asked for. */
export function makeGuesses(
  repoRoot: string,
  record: ReplayedHistory,
  context: MeasureContext,
  seeds: number[],
  flows?: Flows
): Runs[] {
  const { eve, market, first, years } = eveOf(repoRoot, context);
  const families: readonly Family[] = flows?.families ?? ['pace', 'work'];
  const readings = flows?.readings ?? measure(record, context);
  const before = measure(
    record,
    { ...context, from: `${eve}-01-01`, until: `${eve}-12-31` },
    families
  );
  const pace = () => paceModelGuess(readings, before, market(), first, years, seeds).cells;
  const work = () =>
    workModelCells({ record: readings, before, market: market(), first, years, seeds });
  const cells = new Map([
    ...(families.includes('pace') ? pace() : []),
    ...(families.includes('work') ? work() : [])
  ]);
  return [
    recordYearsGuess(record, context, seeds, flows !== undefined),
    { id: 'pace-model', cells, cannotSay: [] }
  ];
}

/** The pace model's terms on each pace line of the record, with and without stretches of years. */
export function paceTerms(repoRoot: string, record: Reading[], context: MeasureContext) {
  const { market, first, years } = eveOf(repoRoot, context);
  return paceModelTerms(record, market(), first, years);
}

/** The terms of its model of work space, with and without stretches of years. */
export function workTerms(repoRoot: string, record: Reading[], context: MeasureContext) {
  const { market, first, years } = eveOf(repoRoot, context);
  return workModelTerms(record, market(), first, years);
}

/** The market's committed data. */
export const MARKET_FILES = [
  `${FOLDER}/series.ndjson.br`,
  `${FOLDER}/national-cost.ndjson.br`,
  COST_INDEX_PATH
];

const CODE_FOLDERS = ['replay/measures', 'replay/guesses'];

const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile();

/**
 * Every file of measures/ and guesses/ but the specs, and whatever they import by a relative path,
 * followed to the end. The pipeline's own imports may name a `.ts` file as `.js`.
 */
export function guessCode(codeRoot: string): string[] {
  const queue = CODE_FOLDERS.flatMap((folder) =>
    readdirSync(join(codeRoot, folder))
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
      .map((name) => `${folder}/${name}`)
  );
  const seen = new Set<string>();
  for (const file of queue) {
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith('.ts')) continue;
    for (const target of importsOf(codeRoot, file)) {
      const typed = target.replace(/\.js$/, '.ts');
      const found = [typed, target, `${target}.ts`, `${target}/index.ts`].find((path) =>
        isFile(join(codeRoot, path))
      );
      if (!found) throw new CannotRun(`${file}: an import of ${target} resolves to no file`);
      queue.push(found);
    }
  }
  return [...seen].sort();
}

type Head = Omit<Runs, 'cells'> & { place: number };
interface Cell {
  id: string;
  key: string;
  values: (number | null)[];
}

/**
 * What `make` gives, kept in the shared cache under a key of all the guesses are made from: the
 * record, the market's data, the code that reads them and the seeds.
 */
export function keptGuesses(o: {
  repoRoot: string;
  codeRoot: string;
  recordKey: string;
  seeds: number[];
  make: () => Runs[];
}): Runs[] {
  const key = keyOf({
    record: o.recordKey,
    market: hashFiles(o.repoRoot, MARKET_FILES),
    code: hashFiles(o.codeRoot, guessCode(o.codeRoot)),
    seeds: o.seeds
  });
  const cache = join(sharedCache().root, 'replay', 'guesses', key);
  const inputs = { guesses: key };
  if (dataProblems(cache, inputs).length === 0) {
    const cells = Map.groupBy(readData<Cell>(cache, 'cells'), (c) => c.id);
    return readData<Head>(cache, 'guesses')
      .sort((a, b) => a.place - b.place)
      .map(({ place: _place, ...head }) => ({
        ...head,
        cells: new Map((cells.get(head.id) ?? []).map((c) => [c.key, c.values]))
      }));
  }
  const made = o.make();
  writeData(
    cache,
    {
      cells: made.flatMap(({ id, cells }) =>
        [...cells].map(([k, values]) => ({ id, key: k, values }))
      ),
      guesses: made.map(({ cells: _cells, ...head }, place) => ({ ...head, place }))
    },
    inputs
  );
  return made;
}
