// The effect audit's command: the limits and documents it runs, and the runs it gathers on
// fixture-0 (§sec-design-runs).
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CATALOGUE, POLICY_KEYS, ROUNDS } from '../src/lib/game/catalogue/rounds';
import { onKeys } from '../src/lib/game/offer';
import type { ScenarioParcels } from '../src/lib/data/scenario-codec';
import { addProject, emptyWorld, pushRev } from '../src/lib/sim/world/columns';
import { firstOfMonth } from '../src/lib/sim/world/dates';
import type { Statics } from '../src/lib/sim/world/statics';
import { ORIGIN_SIM } from '../src/lib/sim/world/types';
import { STAGE_ORDER } from '../src/lib/timelapse/types';
import { DEFAULT_POLICY4 } from '../src/lib/timeline/policy4';
import { openEngine } from './lib/engine-runner';
import { monthName, partsSeries, type AuditRun } from './lib/effect-audit';
import {
  FINISHED_LIMITS,
  auditDocuments,
  auditProjectsOf,
  auditRunOf,
  gatherRuns,
  limitsOfRound,
  main,
  type AuditIo,
  type Gathered
} from './effect-audit';
import { auditOf, type Verdict } from './lib/effect-audit';
import { runMonotone } from './money-monotone';
import { openWorlds, type Worlds } from './record-check';

const FIXTURE = 'e2e/fixtures/data/fixture-0';
/** Enough for one gathering of the fixture's runs; a test timeout, not a wait. */
const FILL_HOOK_MS = 600_000;

let memo: Promise<{ worlds: Worlds; gathered: Gathered }> | null = null;

/**
 * One `openWorlds` and one `gatherRuns` on fixture-0 without the map's files, shared by the file:
 * every run in it is made where the map's files cannot be read.
 */
function fixtureGathered(): Promise<{ worlds: Worlds; gathered: Gathered }> {
  memo ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-simulation-only-'));
    try {
      for (const name of [
        'manifest.json',
        'neighborhoods.geojson',
        'transit.json',
        'parcels',
        'scenarios'
      ])
        cpSync(join(FIXTURE, name), join(dir, name), { recursive: true });
      const worlds = await openWorlds(dir);
      const gathered = await gatherRuns(worlds, { dir });
      return { worlds, gathered };
    } finally {
      rmSync(dir, { recursive: true });
    }
  })();
  return memo;
}

const keysOfRounds = (pred: (round: number) => boolean) =>
  CATALOGUE.filter((e) => pred(e.round)).map((e) => e.key);

describe('limitsOfRound', () => {
  it('offers the rounds through its own and edits the rounds won before it', () => {
    const l = limitsOfRound(2);
    for (const k of keysOfRounds((r) => r <= 2)) expect(l.offered.has(k)).toBe(true);
    for (const k of keysOfRounds((r) => r === 3)) expect(l.offered.has(k)).toBe(false);
    expect([...l.editable].sort()).toEqual(keysOfRounds((r) => r === 1).sort());
    expect(l.whole).toBe(false);
    expect(FINISHED_LIMITS.whole).toBe(true);
  });
});

describe('auditDocuments', () => {
  it(
    'names each policy, each round and every policy, and turns on only what its limits offer',
    async () => {
      const { worlds } = await fixtureGathered();
      const { subjects, allOff } = auditDocuments(worlds.cal);
      expect(subjects.map((s) => s.subject)).toEqual([
        ...POLICY_KEYS,
        'round-1',
        'round-2',
        'round-3',
        'round-4',
        'every-policy'
      ]);
      for (const key of POLICY_KEYS) {
        const on = onKeys(subjects.find((s) => s.subject === key)!.doc);
        expect([...on].every((k) => k === key)).toBe(true);
      }
      for (let r = 1; r <= ROUNDS; r++) {
        const on = onKeys(subjects.find((s) => s.subject === `round-${r}`)!.doc);
        const allowed = new Set(keysOfRounds((x) => x <= r));
        expect(on.size).toBeGreaterThan(0);
        expect([...on].every((k) => allowed.has(k))).toBe(true);
      }
      expect(allOff.map((s) => s.subject)).toEqual(['round-1', 'round-2', 'round-3', 'round-4']);
      for (const { doc } of allOff) {
        const policies = Object.values(doc.kinds).flat();
        expect(policies.length).toBeGreaterThan(0);
        expect(onKeys(doc).size).toBe(0);
      }
    },
    FILL_HOOK_MS
  );
});

describe('gatherRuns on fixture-0', () => {
  it(
    'gives each run parts that sum to its engine series, one entry a row, and unique ids',
    async () => {
      const { worlds, gathered } = await fixtureGathered();
      const { runs } = gathered;
      expect(runs.dataset).toBe(worlds.datasetVersion);
      expect(runs.asOf).toBe(worlds.asOf);
      expect(worlds.run(DEFAULT_POLICY4, { series: true }).months[0]).toBe(
        firstOfMonth(worlds.asOf)
      );
      const all: { subject: string; run: AuditRun }[] = [
        { subject: 'comparison', run: runs.comparison },
        ...runs.subjects,
        ...runs.allOff
      ];
      expect(runs.subjects).toHaveLength(POLICY_KEYS.length + ROUNDS + 1);
      expect(runs.allOff).toHaveLength(ROUNDS);
      const n = runs.comparison.series.net.length;
      expect(n).toBeGreaterThan(0);
      // Not vacuous: homes complete in the window.
      expect(runs.comparison.series.net[n - 1]).toBeGreaterThan(0);
      for (const { run } of all) {
        const s = run.series;
        for (const x of [s.net, s.funded, s.affordable, s.waiting]) expect(x).toHaveLength(n);
        expect(partsSeries(run.projects, runs.asOf, n)).toEqual(s.net);
        const ids = run.projects.map((p) => p.id);
        expect(new Set(ids).size).toBe(ids.length);
        for (const p of run.projects) {
          const before = p.construction !== null && p.construction <= runs.asOf;
          expect(before && p.existing > 0).toBe(false);
        }
      }
      expect(gathered.secs.length).toBeGreaterThanOrEqual(all.length);
    },
    FILL_HOOK_MS
  );

  // What a map change leaves as it was: the checks' worlds and engine read no file of the map's.
  // The gathering was made without them; the whole fixture gives the same comparison and plan
  // effect here, and the same drops in the next test.
  it(
    "gives the same run on the whole fixture as without the map's files",
    async () => {
      const { gathered } = await fixtureGathered();
      const whole = await openWorlds(FIXTURE);
      const law = whole.run(DEFAULT_POLICY4, { series: true, money: true });
      expect(auditRunOf(law, whole)).toEqual(gathered.runs.comparison);
      const pre = whole.run(DEFAULT_POLICY4, { series: true, base: 'preFzp' });
      const at = law.months.findIndex((m) => monthName(m) === '2045-12');
      expect(law.rows[at].completedNet - pre.rows[at].completedNet).toBe(gathered.planEffect2045);
    },
    FILL_HOOK_MS
  );

  it(
    "keeps the start model's kept falls, the monotone report's drops and the plan's 2045 effect",
    async () => {
      const { worlds, gathered } = await fixtureGathered();
      expect(gathered.runs.keptFalls).toEqual(worlds.cal.initiation.keptFalls);
      const engine = await openEngine({ dir: FIXTURE });
      try {
        expect(gathered.runs.drops).toEqual((await runMonotone(engine)).offenders);
      } finally {
        engine.close();
      }
      expect(Number.isFinite(gathered.planEffect2045)).toBe(true);
    },
    FILL_HOOK_MS
  );
});

describe('auditProjectsOf with revisions', () => {
  it("gives a row its last revision's homes and stories", () => {
    const w = emptyWorld(0);
    const p = w.projects;
    const row = addProject(p);
    p.origin[row] = ORIGIN_SIM;
    p.src[row] = 0;
    p.units[row] = 10;
    p.stories[row] = 4;
    p.existing[row] = 2;
    const S = STAGE_ORDER.length;
    p.entered[row * S] = 100;
    p.entered[row * S + STAGE_ORDER.indexOf('construction')] = 300;
    p.entered[row * S + STAGE_ORDER.indexOf('complete')] = 400;
    pushRev(p, row, 100, 10, 4);
    pushRev(p, row, 200, 14, 6);
    const parcels = { id: ['p0'] } as unknown as ScenarioParcels;
    const [a] = auditProjectsOf(w, {} as Statics, parcels, 50);
    expect([a.homes, a.existing, a.stories]).toEqual([12, 2, 6]);
    pushRev(p, row, 250, 8, null);
    const [b] = auditProjectsOf(w, {} as Statics, parcels, 50);
    expect([b.homes, b.stories]).toEqual([6, null]);
  });
});

describe('a fixture-0 run whose projects are revised', () => {
  it(
    "sums its parts to the engine's net in every month, counting a revised row at its size",
    async () => {
      const worlds = await openWorlds(FIXTURE);
      // Every pre-construction stage revises, and every revision shrinks a row (0.5x to 0.75x):
      // fixture-0's own revision probability is 0.
      for (const a of worlds.cal.revision.at) {
        a.probability = 1;
        a.ratio = { ...a.ratio, probs: a.ratio.probs.map((_, i) => (i === 1 ? 1 : 0)) };
      }
      const r = worlds.run(DEFAULT_POLICY4, { series: true, money: true });
      const run = auditRunOf(r, worlds);
      const n = run.series.net.length;
      const p = r.world.projects;
      const S = STAGE_ORDER.length;
      const complete = STAGE_ORDER.indexOf('complete');
      const last = r.months[n - 1];
      let revised = 0;
      for (let row = 0; row < p.n; row++) {
        const at = p.revLast[row];
        const done = p.entered[row * S + complete];
        if (at < 0 || p.revUnits[at] === p.units[row]) continue;
        if (done < p.revDay[at] || done > last) continue;
        revised++;
      }
      // Not vacuous: some row completes in the window at a size other than its start's.
      expect(revised).toBeGreaterThan(0);
      expect(partsSeries(run.projects, worlds.asOf, n)).toEqual(run.series.net);
    },
    FILL_HOOK_MS
  );
});

function recorder(): { io: AuditIo; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (l) => out.push(l), err: (l) => err.push(l) }, out, err };
}

const SIMULATION = '0123456789abcdef';
/** The runs as if the dataset named its simulation, which a fixture does not, and `dataset`. */
const withKey = (gathered: Gathered, dataset = gathered.runs.dataset): Gathered => ({
  ...gathered,
  runs: { ...gathered.runs, dataset, simulation: SIMULATION }
});

describe('main', () => {
  it('exits 2 with one stderr line and nothing on stdout for a bad source', async () => {
    const a = recorder();
    expect(await main(['/no/such/dir'], a.io)).toBe(2);
    expect(a.err[0]).toMatch(/^effect-audit: no dataset at /);
    expect(a.out).toEqual([]);
    const b = recorder();
    expect(await main([], b.io)).toBe(2);
    expect(b.err[0]).toBe(
      'effect-audit: usage: npx tsx scripts/effect-audit.ts <datasetDir> | ' +
        '--version <v> [--from <origin>] [--json]'
    );
    expect(b.out).toEqual([]);
    const c = recorder();
    expect(await main(['--version', 'fixture-0', '--from', 'http://127.0.0.1:9'], c.io)).toBe(2);
    expect(c.err[0]).toMatch(/^effect-audit: no dataset fixture-0 at /);
    expect(c.out).toEqual([]);
  });

  it(
    'prints one JSON object of four keys, then text with verdicts on fixture-0',
    async () => {
      const gathered = withKey((await fixtureGathered()).gathered);
      const gather = async () => gathered;
      const j = recorder();
      const code = await main([FIXTURE, '--json'], j.io, { verdicts: [], gather });
      const report = JSON.parse(j.out.join('\n'));
      expect(Object.keys(report).sort()).toEqual(['flags', 'lines', 'rows', 'verdicts']);
      expect(report.flags.some((f: { kind: string }) => f.kind === 'off-differs')).toBe(false);
      expect(code).toBe(report.flags.length > 0 ? 1 : 0);
      expect(
        report.lines.filter((l: string) =>
          /^Plan effect Dec 2045: -?[\d,]+ homes, beside the Controller's 8,504 to 14,646 units by 2045/.test(
            l
          )
        )
      ).toHaveLength(1);

      const { flags } = auditOf(gathered.runs);
      const entryOf = (key: string, limit: boolean): Verdict =>
        limit
          ? {
              key,
              mechanism: 'fixture limit',
              evidence: "the owner's ruling fixture",
              tier: 4,
              limit: true,
              ruled: '2026-11-28',
              simulation: SIMULATION
            }
          : {
              key,
              mechanism: 'fixture',
              evidence: 'fixture',
              tier: 3,
              ruled: '2026-11-27',
              simulation: SIMULATION
            };
      const [first, ...rest] = flags.map((f) => f.key);
      const limits = first === undefined ? 0 : 1;
      const verdicts: Verdict[] = [
        ...(first === undefined ? [] : [entryOf(first, true)]),
        ...rest.map((k) => entryOf(k, false)),
        entryOf('nothing:no-effect:2030-12', false),
        entryOf('gone:no-effect:2030-12', true)
      ];
      const t = recorder();
      expect(await main([FIXTURE], t.io, { verdicts, gather })).toBe(0);
      expect(t.out.slice(0, 2)).toEqual(['Dataset fixture-0', `Simulation ${SIMULATION}`]);
      expect(t.out).toContain('Verdict matches no flag: nothing:no-effect:2030-12');
      expect(t.out).toContain('Stated limit matches no flag: gone:no-effect:2030-12');
      expect(t.out).toContain(`Stated limits: ${limits} flag${limits === 1 ? '' : 's'}`);
      if (first !== undefined) {
        expect(t.out).toContain(
          `Flag ${first}: ${flags[0].homes.toLocaleString('en-US')} homes, stated limit`
        );
      }
      expect(t.out.some((l) => /^Longest run: .+, \d+\.\d s$/.test(l))).toBe(true);
      expect(t.out[t.out.length - 1]).toBe(
        `${flags.length} flags: ${flags.length - limits} by a verdict, ${limits} by a stated ` +
          'limit, 0 without either'
      );

      const u = recorder();
      const code1 = await main([FIXTURE], u.io, { verdicts: verdicts.slice(limits), gather });
      expect(code1).toBe(limits === 1 ? 1 : 0);
      if (first !== undefined) {
        expect(u.out).toContain(
          `Flag ${first}: ${flags[0].homes.toLocaleString('en-US')} homes, no verdict or limit`
        );
      }
    },
    FILL_HOOK_MS
  );

  it(
    'a verdict answers the simulation key it names, whatever the dataset version',
    async () => {
      const { gathered } = await fixtureGathered();
      const { flags } = auditOf(gathered.runs);
      expect(flags.length).toBeGreaterThan(0);
      const verdicts = flags.map(({ key }): Verdict => ({
        key,
        mechanism: 'm',
        evidence: 'e',
        tier: 3,
        ruled: '2026-12-24',
        simulation: SIMULATION
      }));
      for (const dataset of ['2026-12-24-00000001', '2026-12-25-00000002']) {
        const { io, out } = recorder();
        const gather = async () => withKey(gathered, dataset);
        expect(await main([FIXTURE], io, { verdicts, gather })).toBe(0);
        expect(out[0]).toBe(`Dataset ${dataset}`);
      }
      const other = withKey(gathered);
      other.runs.simulation = 'f'.repeat(16);
      const { io } = recorder();
      expect(await main([FIXTURE], io, { verdicts, gather: async () => other })).toBe(1);
    },
    FILL_HOOK_MS
  );

  it(
    'says why no verdict matches a dataset that names no simulation key',
    async () => {
      const { gathered } = await fixtureGathered();
      expect(gathered.runs.simulation).toBeNull();
      const gather = async () => gathered;
      const why = /^No verdict is matched: dataset fixture-0 names no simulation key/;
      const text = recorder();
      expect(await main([FIXTURE], text.io, { gather })).toBe(1);
      expect(text.out[1]).toMatch(why);
      const json = recorder();
      await main([FIXTURE, '--json'], json.io, { gather });
      expect(JSON.parse(json.out[0]).lines[0]).toMatch(why);
    },
    FILL_HOOK_MS
  );
});
