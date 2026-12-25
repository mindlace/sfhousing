// `npx tsx scripts/effect-audit.ts <datasetDir> | --version <v> [--from <origin>] [--json]`
// (effect-audit spec, A1): steps the empty document, each catalogue policy alone, each round over
// the rounds before it, every policy, and each round's document with every policy off, in the
// world engine on the dataset's default outlook, and gathers what `auditOf` reads.
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import type { ScenarioParcels } from '../src/lib/data/scenario-codec';
import { CATALOGUE, POLICY_KEYS, ROUNDS, type PolicyKey } from '../src/lib/game/catalogue/rounds';
import { limitsOf, runnable, type Limits } from '../src/lib/game/limits';
import { catalogueDoc, offerThrough } from '../src/lib/game/offer';
import { NEW_GAME } from '../src/lib/game/state';
import { BUILDING_TYPES } from '../src/lib/sim/choice/types';
import type { Statics } from '../src/lib/sim/world/statics';
import {
  NO_BTYPE,
  NO_DAY,
  ORIGIN_MASTER,
  ORIGIN_PHASE,
  ORIGIN_SIM,
  type World
} from '../src/lib/sim/world/types';
import type { Day } from '../src/lib/timelapse/time';
import { STAGE_ORDER, type Calibration } from '../src/lib/timelapse/types';
import { DEFAULT_POLICY4, type SimPolicy4 } from '../src/lib/timeline/policy4';
import { openEngine, parseSourceArgs, type DataSource } from './lib/engine-runner';
import { VERDICTS } from './effect-audit-verdicts';
import {
  AuditDefect,
  answerLines,
  answerOf,
  auditExit,
  isStatedLimit,
  auditOf,
  flagDetailLines,
  monthName,
  reportLines,
  unmatchedVerdicts,
  verdictMatches,
  type EffectRow,
  type Verdict,
  type AuditProject,
  type AuditRun,
  type AuditRuns
} from './lib/effect-audit';
import { runMonotone } from './money-monotone';
import { openWorlds, type WorldRun, type Worlds } from './record-check';

export interface AuditDoc {
  subject: string;
  doc: SimPolicy4;
}

const keysThrough = (round: number): PolicyKey[] =>
  CATALOGUE.filter((e) => e.round <= round).map((e) => e.key);

/**
 * A game's limits in round `round`: the rounds through it offered, the rounds won before it
 * editable (a policy is fixed until the player has won with it).
 */
export function limitsOfRound(round: number): Limits {
  return limitsOf({ ...NEW_GAME, phase: 'runs', round, editable: keysThrough(round - 1) });
}

/** A finished game's limits: every lever but painted zoning. */
export const FINISHED_LIMITS: Limits = limitsOf({
  ...NEW_GAME,
  phase: 'runs',
  round: ROUNDS,
  finished: true
});

/** The documents the audit steps, each through the limits the page runs it with. */
export function auditDocuments(cal: Calibration): { subjects: AuditDoc[]; allOff: AuditDoc[] } {
  const subjects: AuditDoc[] = [];
  for (const e of CATALOGUE) {
    subjects.push({
      subject: e.key,
      doc: runnable(catalogueDoc(cal, [e.key]), limitsOfRound(e.round))
    });
  }
  for (let r = 1; r <= ROUNDS; r++) {
    subjects.push({
      subject: `round-${r}`,
      doc: runnable(catalogueDoc(cal, keysThrough(r)), limitsOfRound(r))
    });
  }
  subjects.push({
    subject: 'every-policy',
    doc: runnable(catalogueDoc(cal, POLICY_KEYS), FINISHED_LIMITS)
  });
  const allOff: AuditDoc[] = [];
  for (let r = 1; r <= ROUNDS; r++) {
    allOff.push({
      subject: `round-${r}`,
      doc: runnable(offerThrough(DEFAULT_POLICY4, r, cal), limitsOfRound(r))
    });
  }
  return { subjects, allOff };
}

const S = STAGE_ORDER.length;
const CONSTRUCTION = STAGE_ORDER.indexOf('construction');
const COMPLETE = STAGE_ORDER.indexOf('complete');

/** Every project row of `world` but its masters (a master never completes; its phases are rows). */
export function auditProjectsOf(
  world: World,
  statics: Statics,
  parcels: ScenarioParcels,
  asOf: Day
): AuditProject[] {
  const p = world.projects;
  const out: AuditProject[] = [];
  const day = (row: number, s: number): Day | null => {
    const d = p.entered[row * S + s];
    return d === NO_DAY ? null : d;
  };
  for (let row = 0; row < p.n; row++) {
    const origin = p.origin[row];
    if (origin === ORIGIN_MASTER) continue;
    // simProjectsOf's first-day loop, copied: the record check outside its world builders is
    // read-only for this unit.
    let first = Infinity;
    for (let s = 0; s < S; s++) {
      const d = day(row, s);
      if (d !== null && d < first) first = d;
    }
    // A row that entered no stage has no part in any month.
    if (!Number.isFinite(first)) continue;
    const src = p.src[row];
    const id =
      origin === ORIGIN_SIM
        ? `lot:${parcels.id[src]}:${p.sub[row]}`
        : origin === ORIGIN_PHASE
          ? `${statics.projects[src].id}:phase:${p.sub[row]}`
          : statics.projects[src].id;
    const construction = day(row, CONSTRUCTION);
    const existing = construction !== null && construction <= asOf ? 0 : p.existing[row];
    // The row's size as last revised (revisions come only before construction), as the engine's
    // series counts it at completion; the start's size without a revision.
    const rev = p.revLast[row];
    const units = rev >= 0 ? p.revUnits[rev] : p.units[row];
    const stories = rev >= 0 ? p.revStories[rev] : p.stories[row];
    out.push({
      id,
      first,
      homes: units - existing,
      existing,
      stories: Number.isNaN(stories) ? null : stories,
      type: p.btype[row] === NO_BTYPE ? null : BUILDING_TYPES[p.btype[row]],
      kind: p.kind[row] === 1 ? 'affordable' : 'market',
      funded: p.funded[row] === 1,
      construction,
      completed: day(row, COMPLETE)
    });
  }
  return out;
}

/** The audit's view of one run (asked `series` and `money`). */
export function auditRunOf(r: WorldRun, worlds: Worlds): AuditRun {
  if (r.money === undefined) throw new AuditDefect('a run without its money series');
  return {
    projects: auditProjectsOf(
      r.world,
      worlds.ds.statics,
      worlds.ds.loaded.fzp.parcels,
      worlds.asOf
    ),
    series: {
      net: r.rows.map((x) => x.completedNet),
      funded: r.money.funded,
      affordable: r.money.affordable,
      waiting: r.money.waiting
    }
  };
}

export interface Gathered {
  runs: AuditRuns;
  secs: { subject: string; secs: number }[];
  /** series.net of the empty document less its preFzp run, at December 2045. */
  planEffect2045: number;
}

/** Steps every document of the audit, and reads the monotone report's drops on `src`. */
export async function gatherRuns(
  worlds: Worlds,
  src: DataSource,
  opts: { clock?: () => number; warn?: (msg: string) => void } = {}
): Promise<Gathered> {
  const clock = opts.clock ?? (() => performance.now());
  const secs: { subject: string; secs: number }[] = [];
  const timed = (subject: string, doc: SimPolicy4): WorldRun => {
    const t0 = clock();
    const r = worlds.run(doc, { series: true, money: true });
    secs.push({ subject, secs: (clock() - t0) / 1000 });
    return r;
  };

  const law = timed('current-law', DEFAULT_POLICY4);
  const { subjects, allOff } = auditDocuments(worlds.cal);
  const subjectRuns = subjects.map(({ subject, doc }) => ({
    subject,
    run: auditRunOf(timed(subject, doc), worlds)
  }));
  const allOffRuns = allOff.map(({ subject, doc }) => ({
    subject,
    run: auditRunOf(timed(`${subject} all off`, doc), worlds)
  }));

  const pre = worlds.run(DEFAULT_POLICY4, { series: true, base: 'preFzp' });
  const at = law.months.findIndex((m) => monthName(m) === '2045-12');
  if (at < 0 || at >= pre.rows.length) throw new Error('the window has no December 2045');
  const planEffect2045 = law.rows[at].completedNet - pre.rows[at].completedNet;

  const engine = await openEngine(src, { warn: opts.warn });
  let drops;
  try {
    drops = (await runMonotone(engine)).offenders;
  } finally {
    engine.close();
  }

  return {
    runs: {
      dataset: worlds.datasetVersion,
      simulation: worlds.simulation,
      asOf: worlds.asOf,
      comparison: auditRunOf(law, worlds),
      subjects: subjectRuns,
      allOff: allOffRuns,
      drops,
      keptFalls: worlds.cal.initiation.keptFalls
    },
    secs,
    planEffect2045
  };
}

export interface AuditIo {
  out(line: string): void;
  err(line: string): void;
}

export interface AuditDeps {
  verdicts?: readonly Verdict[];
  gather?: (worlds: Worlds, src: DataSource) => Promise<Gathered>;
}

const USAGE =
  'usage: npx tsx scripts/effect-audit.ts <datasetDir> | --version <v> [--from <origin>] [--json]';

const CONSOLE_IO: AuditIo = {
  out: (line) => console.log(line),
  err: (line) => console.error(line)
};

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const group = (n: number): string => n.toLocaleString('en-US');

/** The audit's report lines for `gathered` (the detail lines are in `lines`, not here). */
function reportOf(gathered: Gathered, rows: readonly EffectRow[]): string[] {
  const { comparison } = gathered.runs;
  const last = comparison.series.net.length - 1;
  const at = (subject: string): EffectRow | undefined =>
    rows.filter((r) => r.subject === subject).at(-1);
  const subjectsOf = (kind: 'zoning' | 'money') =>
    CATALOGUE.filter((e) => e.kind === kind).flatMap((e) => {
      const row = at(e.key);
      return row ? [row] : [];
    });
  const longest = gathered.secs.reduce<{ subject: string; secs: number } | null>(
    (a, s) => (a === null || s.secs > a.secs ? s : a),
    null
  );
  return reportLines({
    planEffect2045: gathered.planEffect2045,
    zoning: subjectsOf('zoning').map((r) => ({
      subject: r.subject,
      horizon: r.horizon,
      effect: r.net,
      law: comparison.series.net[last]
    })),
    money: subjectsOf('money').map((r) => ({
      subject: r.subject,
      horizon: r.horizon,
      funded: r.funded,
      net: r.net
    })),
    longest
  });
}

/**
 * Runs the audit. 0: every flag has a verdict or a stated limit; 1: one has neither; 2: it could
 * not run.
 */
export async function main(
  argv: string[],
  io: AuditIo = CONSOLE_IO,
  deps: AuditDeps = {}
): Promise<0 | 1 | 2> {
  try {
    const parsed = parseSourceArgs(argv, { json: 'bool' });
    if ('error' in parsed) {
      const missing = parsed.error.startsWith('give a dataset directory');
      io.err(`effect-audit: ${missing ? USAGE : `${parsed.error}; ${USAGE}`}`);
      return 2;
    }
    const { src, flags: given } = parsed;
    const json = given.json === true;
    const verdicts = deps.verdicts ?? VERDICTS;
    const gather = deps.gather ?? ((w, s) => gatherRuns(w, s, { warn: io.err }));
    const worlds = await openWorlds(src, { warn: io.err });
    const gathered = await gather(worlds, src);
    const { rows, flags } = auditOf(gathered.runs);
    const { dataset, simulation } = gathered.runs;
    const exit = auditExit(flags, verdicts, simulation);
    const mine = verdicts.filter((v) => v.simulation === simulation);
    const unmatched = unmatchedVerdicts(flags, verdicts, simulation);

    // A fixture and an older version name none.
    const answered =
      simulation === null
        ? `No verdict is matched: dataset ${dataset} names no simulation key, and each verdict ` +
          'answers the key it names'
        : `Simulation ${simulation}`;
    const lines: string[] = simulation === null ? [answered] : [];
    const flagLines: string[] = [];
    let byLimit = 0;
    let without = 0;
    for (const f of flags) {
      const v = answerOf(f.key, verdicts, simulation);
      const answer = !v ? 'no verdict or limit' : isStatedLimit(v) ? 'stated limit' : 'verdict';
      if (!v) without += 1;
      else if (isStatedLimit(v)) byLimit += 1;
      flagLines.push(
        `Flag ${f.key}: ${group(f.homes)} homes, ${answer}`,
        ...flagDetailLines(gathered.runs, rows, f)
      );
      lines.push(...flagDetailLines(gathered.runs, rows, f));
    }
    const answers = answerLines(flags, verdicts, simulation);
    const unmatchedLines = unmatched.map(
      (v) => `${isStatedLimit(v) ? 'Stated limit' : 'Verdict'} matches no flag: ${v.key}`
    );
    const report = reportOf(gathered, rows);
    lines.push(...answers, ...unmatchedLines, ...report);

    if (json) {
      io.out(
        JSON.stringify(
          {
            rows,
            flags,
            verdicts: mine.map((v) => ({
              ...v,
              matched: flags.some((f) => verdictMatches(v, f.key, simulation))
            })),
            lines
          },
          null,
          2
        )
      );
    } else {
      io.out(`Dataset ${dataset}`);
      io.out(answered);
      for (const l of flagLines) io.out(l);
      for (const l of answers) io.out(l);
      for (const l of unmatchedLines) io.out(l);
      for (const l of report) io.out(l);
      io.out(
        `${flags.length} flags: ${flags.length - byLimit - without} by a verdict, ` +
          `${byLimit} by a stated limit, ${without} without either`
      );
    }
    return exit;
  } catch (e) {
    io.err(`effect-audit: ${messageOf(e)}`);
    return 2;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      console.error(`effect-audit: ${messageOf(e)}`);
      process.exitCode = 2;
    }
  );
}
