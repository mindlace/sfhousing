import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim } from '../lib/claim';
import { claimsBeforeSpace } from '../lib/evidence';
import type { Fetcher } from '../lib/http';
import { groupHere } from '../history/history-repo';
import { HAND_READ_SPACE_PATH } from '../history/space';
import { spaceRepo, useRow, USE_SOURCE, type MadeSpace } from '../history/space-fixture';
import { readLots } from '../lots/run';
import { assemble } from './assemble';
import { candidates, readCandidateRules, type Pair } from './candidates';
import { claim, kase, linkClaim, lot, permit } from './fixture';
import { findingsCommand } from './findings';
import { newPermit, PRJ, project } from './grouping-fixture';
import { judgeCommand } from './judge';
import { reportInput } from './report';
import { formatCounts, load, readGroupsManifest } from './run';
import { groupClaims, groupIndex, NO_SPACE_MEMBERS, spaceMembers } from './space-members';
import { pairState, stateHash } from './state';
import { stated } from './stated';
import { buildIndex } from './things';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'space-members-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const LOT = '0001001';
const HELD = '201406239136';
const NEW = '200011044925';
const OTHER = '201801010001';
const key = (id: string): string => `permit:${id}`;
const ADDS: MadeSpace = { adds_floor_area: 0.95 };
/** An alteration another source holds, with its row of the extract of uses. */
const heldAlteration = (id: string): Claim[] => [
  claim('datasf-permits-named', permit(id), 'filed', {
    day: '2014-06-23',
    field: 'filed_date',
    values: { permitType: '3' }
  }),
  linkClaim('datasf-permits-named', permit(id), lot(LOT), 'block'),
  claim(USE_SOURCE, permit(id), 'status', {
    field: 'proposed_use',
    values: { existingUse: 'office', proposedUse: 'office' }
  })
];
const CLAIMS = [
  ...heldAlteration(HELD),
  ...useRow(NEW, { filed: '2000-11-04', lot: LOT }),
  ...useRow(OTHER, { filed: '2018-01-01', lot: LOT })
];

describe('spaceMembers', () => {
  it('lets in the permits judged to change floor area or use, and says which are new', () => {
    const root = temp();
    const dataDir = spaceRepo(root, CLAIMS, {
      space: {
        [key(HELD)]: ADDS,
        [key(NEW)]: { homes_from_garage: 0.95 },
        [key(OTHER)]: { adds_floor_area: 0.3 }
      }
    });
    const m = spaceMembers(root, dataDir);
    expect([...m.admitted].sort()).toEqual([key(NEW), key(HELD)]);
    expect([...m.added]).toEqual([key(NEW)]);
  });

  it("lets in a permit on a reader's yes alone", () => {
    const root = temp();
    const dataDir = spaceRepo(root, CLAIMS);
    const path = join(root, HAND_READ_SPACE_PATH);
    mkdirSync(dirname(path), { recursive: true });
    const read = {
      thing: key(OTHER),
      why: 'a story added',
      adds_floor_area: 'yes',
      removes_floor_area: 'no',
      changes_use: 'no',
      homes_from_garage: 'no',
      usesBefore: null,
      usesAfter: null,
      squareFeet: null,
      drawn: []
    };
    writeFileSync(path, JSON.stringify({ permits: [read] }));
    expect([...spaceMembers(root, dataDir).added]).toEqual([key(OTHER)]);
  });

  it('lets in none, and reads no evidence, while there is no answer', () => {
    expect(spaceMembers(temp(), temp())).toEqual(NO_SPACE_MEMBERS);
  });
});

describe('the claims and the index of the grouping', () => {
  it('gives the claims before space, then every claim about a new permit let in', () => {
    const root = temp();
    const dataDir = spaceRepo(root, CLAIMS, { space: { [key(HELD)]: ADDS, [key(NEW)]: ADDS } });
    const before = [...claimsBeforeSpace(dataDir)];
    const all = [...groupClaims(dataDir, spaceMembers(root, dataDir))];
    expect(all.slice(0, before.length)).toEqual(before);
    const more = all.slice(before.length);
    expect(more).toHaveLength(useRow(NEW, { filed: '2000-11-04', lot: LOT }).length);
    expect(new Set(more.map((c) => c.about.id))).toEqual(new Set([NEW]));
    expect([...groupClaims(dataDir, NO_SPACE_MEMBERS)]).toEqual(before);
  });

  it('asks the pairs held before the same questions, though a case names a new permit', () => {
    const [k1, k2] = ['2015-000001PRJ', '2015-000002PRJ'];
    const names = (id: string): Claim => linkClaim(PRJ, kase(id), permit(NEW), 'building_permits');
    const root = temp();
    const dataDir = spaceRepo(
      root,
      [
        ...CLAIMS,
        ...newPermit('201901010001', LOT, 12),
        ...project(k1, LOT),
        ...project(k2, LOT),
        names(k1),
        names(k2)
      ],
      { space: { [key(HELD)]: ADDS, [key(NEW)]: ADDS } }
    );
    const { input, q } = load(root, dataDir);
    const index = buildIndex(claimsBeforeSpace(dataDir), readLots(dataDir));
    const s = stated(index);
    const old = candidates(index, s, readCandidateRules(root)).pairs;
    const asked = (pairs: Pair[], hash: (p: Pair) => string): string[] =>
      pairs.map((p) => `${p.a} ${p.b} ${p.rules.join()} ${hash(p)}`);
    const isNew = (p: Pair): boolean => p.rules.includes('site/space');
    expect(old.length).toBeGreaterThan(2);
    expect(
      asked(
        input.pairs.filter((p) => !isNew(p)),
        input.hashOf
      )
    ).toEqual(asked(old, (p) => stateHash(pairState(index, s, p.a, p.b), q)));
    expect(input.pairs.filter(isNew)).toEqual([
      { a: key(NEW), b: key(HELD), rules: ['site/space'] }
    ]);
    expect(input.stated.dangling.map((d) => d.to)).toEqual([key(NEW), key(NEW)]);
  });

  it('holds what a new permit says of itself, for its question', () => {
    const root = temp();
    const dataDir = spaceRepo(root, CLAIMS, { space: { [key(NEW)]: ADDS } });
    const index = groupIndex(dataDir, spaceMembers(root, dataDir));
    expect([...index.things.keys()].sort()).toEqual([key(NEW), key(HELD)]);
    expect(index.things.get(key(NEW))).toMatchObject({ kind: 'alteration permit', lots: [LOT] });
  });
});

describe('the commands', () => {
  async function dryRun(root: string, dataDir: string): Promise<string> {
    const out: string[] = [];
    const code = await judgeCommand({
      repoRoot: root,
      dataDir,
      rawDir: join(root, 'raw'),
      args: ['--dry-run'],
      env: {},
      today: '2026-12-29',
      out: (l) => out.push(l),
      err: (l) => out.push(l)
    });
    expect(code).toBe(0);
    return out.join('\n');
  }

  it('asks of the new pairs once there are answers, and writes a project for each new permit', async () => {
    const root = temp();
    const dataDir = spaceRepo(root, CLAIMS, {
      space: { [key(HELD)]: ADDS, [key(NEW)]: ADDS, [key(OTHER)]: ADDS }
    });
    expect(await dryRun(root, dataDir)).toMatch(/^wanted 3 had 0 to ask 3 /);
    groupHere(root, dataDir);
    const { counts } = readGroupsManifest(dataDir);
    expect(counts).toMatchObject({ things: 3, notAsked: 3 });
    // The held permit's project is settled as it was; the two new ones wait for an answer.
    expect(formatCounts(counts).split('\n')).toEqual(
      expect.arrayContaining([
        'projects settled 1 unsettled 0 contradicted 0',
        'projects of new permits alone settled 0 unsettled 2 contradicted 0'
      ])
    );
    const loaded = load(root, dataDir);
    expect(reportInput(assemble(loaded.input), loaded, root, dataDir).sizes).toEqual([1]);
  });

  it('hears a finding about a new permit alike in `findings list` and `group`', async () => {
    const root = temp();
    const dataDir = spaceRepo(root, CLAIMS, { space: { [key(HELD)]: ADDS, [key(NEW)]: ADDS } });
    const path = join(root, 'reference/findings/agent/one.json');
    mkdirSync(dirname(path), { recursive: true });
    const finding = {
      id: 'agent-1',
      kind: 'finding',
      records: [permit(HELD), permit(NEW)],
      relation: 'same',
      document: {
        title: 'Minutes',
        publisher: 'City',
        url: 'https://example.org/minutes',
        retrieved: '2026-12-29',
        sha256: 'a'.repeat(64),
        text: null
      },
      quote: 'the same work',
      by: 'agent',
      case: null
    };
    writeFileSync(path, JSON.stringify({ entries: [finding] }));
    const out: string[] = [];
    const code = await findingsCommand({
      repoRoot: root,
      dataDir,
      rawDir: join(root, 'raw'),
      args: ['list'],
      http: {} as Fetcher,
      out: (l) => out.push(l),
      err: (l) => out.push(l)
    });
    expect([code, out[0]]).toEqual([0, expect.stringMatching(/^agent-1 unchecked /)]);
    const standing = load(root, dataDir).input.standings[0];
    expect(`${standing.finding} ${standing.status} ${standing.note}`).toBe(out[0]);
  });

  it('asks and writes nothing new while there is none', async () => {
    const root = temp();
    const dataDir = spaceRepo(root, CLAIMS);
    expect(await dryRun(root, dataDir)).toMatch(/^wanted 0 had 0 to ask 0 /);
    groupHere(root, dataDir);
    const { counts, inputs } = readGroupsManifest(dataDir);
    expect(counts).toMatchObject({ things: 1, notAsked: 0, wouldUnite: 0 });
    expect(inputs.space).toBe('none');
  });
});
