import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { Claim, DerivedItem, Subject } from '../lib/claim';
import { keyOf } from '../lib/key';
import { writeJson } from '../lib/store';
import { repoRoot } from '../test/fixture';
import { candidates, readCandidateRules } from '../group/candidates';
import { claim, kase, permit } from '../group/fixture';
import { answersFor, DAY, newPermit, type Said } from '../group/grouping-fixture';
import { judgmentItem, writeJudgments } from '../group/judgments';
import { readQuestions } from '../group/questions';
import { pairState, stateHash } from '../group/state';
import { stated } from '../group/stated';
import { buildIndex } from '../group/things';
import type { Ground, Work } from '../imagery/files';
import { groupHere, historyRepo } from './history-repo';
import { checkClaim, readingClaim } from './imagery-fixture';
import { historyProjectsInputs, historyThingsInputs } from './key';
import { formatCounts, historyCommand, historyKeyCommand } from './run';
import { HISTORY_PACK_QUALITY } from './output';
import { readProjectsManifest, readThingsManifest } from './store';

const fault = vi.hoisted(() => ({ on: false, projects: false }));
vi.mock('./trace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./trace')>();
  return {
    ...actual,
    traceProject: (...args: Parameters<typeof actual.traceProject>) => {
      const found = actual.traceProject(...args);
      return fault.projects
        ? [
            ...found,
            {
              thing: 'case:X',
              item: 'history#case:X',
              claim: 'thing#case:X',
              why: actual.WHY.fromUnknown
            }
          ]
        : found;
    },
    traceRecord: (o: Parameters<typeof actual.traceRecord>[0]) => {
      const result = actual.traceRecord(o);
      if (!fault.on) return result;
      return {
        ...result,
        unexplained: [
          {
            thing: 'permit:X',
            item: 'event#permit:X:authorised',
            claim: 'c',
            why: actual.WHY.neither
          }
        ],
        unexplainedByKind: { ...result.unexplainedByKind, neither: 1 }
      };
    }
  };
});

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'history-run-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const NEW = 'datasf-permits-newcon';
const P1 = '201901010001';
const P2 = '201902020002';
const K = '2018-000001PRJ';
const LOTS = { L1: '0001001' };

/** P1 and P2 on one lot, each with an issued day and a first certificate; and a case. */
const building = (id: string, issued: string, homes: number): Claim[] => [
  ...newPermit(id, 'L1', homes),
  claim(NEW, permit(id), 'issued', {
    day: issued,
    field: 'issued_date',
    values: { permitType: '1' }
  }),
  claim('datasf-unit-completions', permit(id), 'certificate', {
    day: '2021-01-01',
    field: 'date_issued',
    figures: { homes },
    values: { documentType: 'CFC' }
  })
];
const CLAIMS: Claim[] = [
  ...building(P1, '2019-03-01', 4),
  ...building(P2, '2019-04-01', 6),
  claim('datasf-planning-projects', kase(K), 'filed', {
    day: '2018-01-01',
    field: 'open_date',
    measure: 'planning-cases'
  })
];

function judge(claims: Claim[], said: [Subject, Subject, Said][]): DerivedItem[] {
  const index = buildIndex(claims, new Map(Object.entries(LOTS)));
  const s = stated(index);
  const { pairs } = candidates(index, s, readCandidateRules(repoRoot));
  const q = readQuestions(repoRoot);
  return said.map(([x, y, what]) => {
    const [a, b] = [`${x.type}:${x.id}`, `${y.type}:${y.id}`].sort();
    const pair = pairs.find((p) => p.a === a && p.b === b);
    if (!pair) throw new Error(`not a candidate: ${a} ${b}`);
    return judgmentItem({
      a: x,
      b: y,
      rules: pair.rules,
      hash: stateHash(pairState(index, s, a, b), q),
      answers: answersFor(what),
      q,
      day: DAY,
      from: [index.things.get(a)!.firstClaim, index.things.get(b)!.firstClaim]
    });
  });
}

/** A repository whose groups are written; `root` holds the group code, `repoRoot` the history's. */
function ready(claims: Claim[] = CLAIMS): { root: string; dataDir: string } {
  const root = temp();
  const dataDir = historyRepo(root, claims, LOTS);
  groupHere(root, dataDir);
  return { root, dataDir };
}

function run(dataDir: string, o: { check?: boolean; force?: boolean } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = historyCommand({
    repoRoot,
    dataDir,
    ...o,
    out: (l) => out.push(l),
    err: (l) => err.push(l)
  });
  return { code, out, err };
}

/** Every file under `dir`, relative, sorted. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p));
    }
  };
  walk(dir);
  return out.sort();
}
const inodes = (dir: string): [string, number][] =>
  filesUnder(dir).map((f) => [f, statSync(join(dir, f)).ino]);

describe('history', () => {
  it('writes the things and the projects with their manifests, and a second run writes nothing', () => {
    const { dataDir } = ready();
    const first = run(dataDir);
    expect(first.err).toEqual([]);
    expect(first.code).toBe(0);

    const things = readThingsManifest(dataDir);
    const projects = readProjectsManifest(dataDir);
    expect(things.key).toBe(keyOf(historyThingsInputs(repoRoot, dataDir)));
    expect(projects.key).toBe(keyOf(historyProjectsInputs(repoRoot, dataDir)));
    expect(projects.inputs.things).toBe(things.key);
    expect(things.quality).toBe(HISTORY_PACK_QUALITY);
    expect(projects.quality).toBe(HISTORY_PACK_QUALITY);
    expect(things.inputs).toEqual(historyThingsInputs(repoRoot, dataDir));
    expect(first.out.at(-2)).toBe(`history-things ${things.key}`);
    expect(first.out.at(-1)).toBe(`history-projects ${projects.key}`);
    expect(things.counts.things.building).toBe(2);
    expect(things.trace.things).toBe(3);
    expect(Object.keys(things.files).sort()).toEqual([
      'events',
      'figures',
      'imagery-events',
      'imagery-sites',
      'sites',
      'things',
      'unsure'
    ]);
    expect(things.files['imagery-sites']).toEqual([]);
    expect(things.files.things.map((f) => f.bucket)).toEqual(['2018', '2019']);
    expect(things.files.sites.map((f) => f.bucket)).toEqual(['0']);
    expect(projects.files.projects.map((f) => f.bucket)).toEqual(['2018', '2019']);
    expect(projects.counts.projects).toEqual({
      open: 1,
      ended: 0,
      delivered: 2,
      'delivered-in-part': 0
    });
    expect(filesUnder(join(dataDir, 'history'))).toEqual([
      'projects/manifest.json',
      'projects/members/2018.ndjson.br',
      'projects/members/2019.ndjson.br',
      'projects/projects/2018.ndjson.br',
      'projects/projects/2019.ndjson.br',
      'things/events/2018.ndjson.br',
      'things/events/2019.ndjson.br',
      'things/figures/2019.ndjson.br',
      'things/manifest.json',
      'things/sites/0.ndjson.br',
      'things/things/2018.ndjson.br',
      'things/things/2019.ndjson.br'
    ]);

    const before = inodes(join(dataDir, 'history'));
    const second = run(dataDir);
    expect(second.code).toBe(0);
    expect(second.out).toEqual(first.out);
    expect(inodes(join(dataDir, 'history'))).toEqual(before);
  });

  it('gives byte-identical files again under --force, rewriting each', () => {
    const { dataDir } = ready();
    expect(run(dataDir).code).toBe(0);
    const dir = join(dataDir, 'history');
    const bytes = filesUnder(dir).map((f) => [f, readFileSync(join(dir, f))] as const);
    const before = inodes(dir);
    expect(run(dataDir, { force: true }).code).toBe(0);
    for (const [f, b] of bytes) expect(readFileSync(join(dir, f)), f).toEqual(b);
    const after = new Map(inodes(dir));
    for (const [f, ino] of before) if (f.endsWith('.br')) expect(after.get(f), f).not.toBe(ino);
  });

  it('exits 0 under --check on what it wrote, and 1 naming each changed bucket and the key', () => {
    const { root, dataDir } = ready();
    expect(run(dataDir).code).toBe(0);
    const clean = run(dataDir, { check: true });
    expect(clean.err).toEqual([]);
    expect(clean.code).toBe(0);

    const manifest = readFileSync(join(dataDir, 'history', 'things', 'manifest.json'));
    const before = inodes(join(dataDir, 'history'));
    // A third building, in 2019: the committed 2019 buckets no longer hold what the inputs give.
    historyRepo(root, [...CLAIMS, ...building('201903030003', '2019-05-01', 1)], LOTS);
    // And the evidence's key moves with it, as the build's does.
    const evidence = join(dataDir, 'evidence', 'manifest.json');
    writeJson(evidence, { ...JSON.parse(readFileSync(evidence, 'utf8')), key: 'moved' });
    const r = run(dataDir, { check: true });
    expect(r.code).toBe(1);
    const text = r.err.join('\n');
    expect(text).toContain('differs: history/things/events/2019.ndjson.br');
    expect(text).toContain('differs: history/things/things/2019.ndjson.br');
    expect(text).not.toContain('history/things/events/2018');
    expect(text).toMatch(/differs: the key of history\/things: [0-9a-f]{16} committed/);
    expect(readFileSync(join(dataDir, 'history', 'things', 'manifest.json'))).toEqual(manifest);
    expect(inodes(join(dataDir, 'history'))).toEqual(before);
  });

  it('exits 1 under --check, writing nothing, when there is no committed history', () => {
    const { dataDir } = ready();
    const r = run(dataDir, { check: true });
    expect(r.code).toBe(1);
    expect(r.err.join('\n')).toContain('no history under reference/data');
    expect(existsSync(join(dataDir, 'history'))).toBe(false);
  });

  it('writes nothing and exits 1 when the trace finds a fault, printing it', () => {
    const { dataDir } = ready();
    fault.on = true;
    try {
      const r = run(dataDir);
      expect(r.code).toBe(1);
      const text = r.err.join('\n');
      expect(text).toContain('unexplained 1');
      expect(text).toContain('the claim is neither used nor listed unused: 1');
      expect(text).toContain('event#permit:X:authorised');
      expect(existsSync(join(dataDir, 'history'))).toBe(false);
      expect(run(dataDir, { check: true }).code).toBe(1);
      expect(existsSync(join(dataDir, 'history'))).toBe(false);
    } finally {
      fault.on = false;
    }
  });

  it('writes nothing and exits 1 when a project item fails its trace, printing it', () => {
    const { dataDir } = ready();
    fault.projects = true;
    try {
      const r = run(dataDir);
      expect(r.code).toBe(1);
      const text = r.err.join('\n');
      expect(text).toContain('a from names an id that is neither a claim nor an item: 3');
      expect(text).toContain('history#case:X');
      // Neither folder was written: the things are held back with the projects.
      expect(existsSync(join(dataDir, 'history'))).toBe(false);
    } finally {
      fault.projects = false;
    }
  });

  it('exits 2 and writes nothing when there are no groups', () => {
    const root = temp();
    const dataDir = historyRepo(root, CLAIMS, LOTS);
    const r = run(dataDir);
    expect(r.code).toBe(2);
    expect(r.err.join('\n')).toContain('no groups under reference/data');
    expect(existsSync(join(dataDir, 'history'))).toBe(false);
  });

  it('moving a thing to another project rewrites only the projects folder, and the things key stays', () => {
    const { root, dataDir } = ready();
    expect(run(dataDir).code).toBe(0);
    const thingsKey = readThingsManifest(dataDir).key;
    const projectsKey = readProjectsManifest(dataDir).key;
    const thingsBefore = inodes(join(dataDir, 'history', 'things'));
    expect(readProjectsManifest(dataDir).counts.projects.delivered).toBe(2);

    // P2 is judged the same building as P1: one project holds both.
    writeJudgments(dataDir, judge(CLAIMS, [[permit(P1), permit(P2), 'same']]));
    groupHere(root, dataDir);
    const r = run(dataDir);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);

    expect(readThingsManifest(dataDir).key).toBe(thingsKey);
    expect(inodes(join(dataDir, 'history', 'things'))).toEqual(thingsBefore);
    const projects = readProjectsManifest(dataDir);
    expect(projects.key).not.toBe(projectsKey);
    expect(projects.inputs.things).toBe(thingsKey);
    expect(projects.counts.projects.delivered).toBe(1);
    expect(projects.files.members.reduce((n, f) => n + f.items, 0)).toBe(3);
  });

  it('prints each count and, with a report, that text in their place', () => {
    const { dataDir } = ready();
    const out: string[] = [];
    const code = historyCommand({
      repoRoot,
      dataDir,
      report: () => 'report text',
      out: (l) => out.push(l),
      err: () => {}
    });
    expect(code).toBe(0);
    expect(out[0]).toBe('report text');
    expect(out).toHaveLength(3);
    const plain = run(dataDir).out;
    expect(plain).toContain('things building 2');
    expect(plain.find((l) => l.startsWith('new structure '))).toMatch(
      / by hand read 0 by bar 0 hand read not asked \d+$/
    );
    expect(plain).toContain('unexplained 0');
  });
});

describe('history, a manifest written before the hand readings', () => {
  it('prints its new-structure counts, the missing ones as 0', () => {
    const { dataDir } = ready();
    expect(run(dataDir).code).toBe(0);
    const m = readThingsManifest(dataDir);
    const { wanted, answered, unanswered, lots, newAtBar, bar } = m.counts.newStructure;
    const old = { wanted, answered, unanswered, lots, newAtBar, bar };
    const counts = { ...m.counts, newStructure: old as typeof m.counts.newStructure };
    expect(formatCounts(counts, m.trace, readProjectsManifest(dataDir).counts, 0)).toContain(
      ' by hand read 0 by bar 0 hand read not asked 0\n'
    );
  });
});

describe('history, the imagery counts', () => {
  it('prints the imagery counts', () => {
    const reading = (n: number, when: string, ground: Ground, work: Work) =>
      readingClaim({ site: '0001001', n, when, ground, work, siteBuildings: [P1] });
    const { dataDir } = ready([
      ...CLAIMS,
      reading(0, '2018-06-01', 'bare', 'not-seen'),
      reading(1, '2020-06-01', 'structure-unfinished', 'seen'),
      checkClaim({ thing: `permit:${P1}`, verdict: 'dead', lots: ['0001001'] })
    ]);
    const { code, out } = run(dataDir);
    expect(code).toBe(0);
    expect(out).toContain('imagery sites 1 readings 2 naip 2');
    expect(out).toContain(
      'imagery events finished-seen 0 ground-broken-stated 0 old-building-gone 0' +
        ' pause-stated 0 resumed-stated 0 site-cleared 0 structure-seen 1 work-resumed 0' +
        ' work-seen 1 work-stopped 0'
    );
    expect(out).toContain('imagery against permit agrees 0 conflicts 0 no permit day 1');
    expect(out).toContain('imagery unassigned 0 finished not delivered 0');
    expect(out).toContain('imagery partner agrees 1 differs 0 not compared 0');
  });
});

describe('history, a manifest written before the imagery folders', () => {
  it('checks it without throwing, and a run writes the folders into it', () => {
    const { dataDir } = ready();
    expect(run(dataDir).code).toBe(0);
    const path = join(dataDir, 'history', 'things', 'manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
      files: Record<string, unknown>;
    };
    delete manifest.files['imagery-sites'];
    delete manifest.files['imagery-events'];
    writeJson(path, manifest);
    const checked = run(dataDir, { check: true });
    expect(checked.err).toEqual([]);
    expect(checked.code).toBe(0);
    expect(run(dataDir).code).toBe(0);
    expect(Object.keys(readThingsManifest(dataDir).files)).toContain('imagery-events');
  });
});

describe('history key', () => {
  it('says whether each key is current, stale or absent, and lists the files it covers', () => {
    const { dataDir } = ready();
    const lines = (step: 'history-things' | 'history-projects' | null): string[] => {
      const out: string[] = [];
      expect(
        historyKeyCommand({ repoRoot, dataDir, step, out: (l) => out.push(l), err: () => {} })
      ).toBe(0);
      return out;
    };
    const things = keyOf(historyThingsInputs(repoRoot, dataDir));
    expect(lines(null)[0]).toBe(`history-things ${things} absent`);
    expect(run(dataDir).code).toBe(0);
    const [t, p] = lines(null);
    expect(t).toBe(`history-things ${things} current`);
    expect(p).toMatch(/^history-projects [0-9a-f]{16} current$/);
    expect(lines('history-things')).toEqual(
      historyThingsInputs(repoRoot, dataDir).files.map((f) => f.path)
    );
    expect(lines('history-projects')).toEqual(
      historyProjectsInputs(repoRoot, dataDir).files.map((f) => f.path)
    );
  });
});
