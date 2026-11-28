// `npx tsx scripts/effect-audit.ts <datasetDir> | --version <v> [--from <origin>] [--json]`
// (effect-audit spec, A1): steps the empty document, each catalogue policy alone, each round over
// the rounds before it, every policy, and each round's document with every policy off, in the
// world engine on the dataset's default outlook, and gathers what `auditOf` reads.
import { performance } from 'node:perf_hooks';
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
import { openEngine, type DataSource } from './lib/engine-runner';
import {
  AuditDefect,
  monthName,
  type AuditProject,
  type AuditRun,
  type AuditRuns
} from './lib/effect-audit';
import { runMonotone } from './money-monotone';
import type { WorldRun, Worlds } from './record-check';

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
    const stories = p.stories[row];
    out.push({
      id,
      first,
      homes: p.units[row] - existing,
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
