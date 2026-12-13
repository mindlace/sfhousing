import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import type { Subject } from '../lib/claim';
import { redactText } from '../lib/redact';
import { dataDir } from '../lib/store';
import { repoRoot } from '../test/fixture';
import { linksBetween, projectOf } from './run';
import { thingKey } from './things';
import { readWorked, workedPairs, workedSchema, type Doc, type WorkedCase } from './worked';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const C1: Subject = { type: 'case', id: '2014-002033PRJ' };
const C2: Subject = { type: 'case', id: '2019-020740PRJ' };
const P1: Subject = { type: 'permit', id: '201505206759' };
const doc: Doc = {
  title: 'Discretionary Review Analysis',
  publisher: 'San Francisco Planning',
  url: 'https://example.org/dr.pdf',
  retrieved: '2026-12-12',
  sha256: 'a'.repeat(64),
  text: null
};

/** A case that holds: C1 and its permit one project, C2 replacing it. */
function holds(): WorkedCase {
  return {
    id: 'w-0001',
    title: '1 Example St',
    why: 'A project re-filed after the first lapsed',
    written: '2026-12-12',
    records: [C1, C2, P1],
    projects: [[C1, P1], [C2]],
    relations: [
      { a: C1, b: C2, relation: 'replaced', document: doc, quote: 'a new design replaces it' },
      { a: C1, b: P1, relation: 'same', document: doc, quote: 'the permit for the project' }
    ],
    status: 'holds',
    note: null
  };
}

describe('workedSchema', () => {
  it('takes a case that holds, each relation with its document', () => {
    expect(workedSchema.safeParse(holds()).success).toBe(true);
  });

  it('refuses a case that holds with no relation, a relation with no document, or a record in two projects', () => {
    const none = { ...holds(), relations: [] };
    expect(workedSchema.safeParse(none).success).toBe(false);

    const noDoc = holds() as unknown as { relations: Record<string, unknown>[] };
    delete noDoc.relations[0].document;
    expect(workedSchema.safeParse(noDoc).success).toBe(false);

    const nullDoc = holds() as unknown as { relations: Record<string, unknown>[] };
    nullDoc.relations[0].document = null;
    expect(workedSchema.safeParse(nullDoc).success).toBe(false);

    const twice = {
      ...holds(),
      projects: [
        [C1, P1],
        [C2, P1]
      ]
    };
    const r = workedSchema.safeParse(twice);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message).join(' ')).toMatch(/two projects/);

    const stranger = { ...holds(), projects: [[C1, P1], [C2], [{ type: 'permit', id: '1' }]] };
    expect(workedSchema.safeParse(stranger).success).toBe(false);

    const badRelation = holds();
    badRelation.relations[0] = { ...badRelation.relations[0], relation: 'cousin' as 'same' };
    expect(workedSchema.safeParse(badRelation).success).toBe(false);
  });

  it('takes an open case with no relation, when its note says what is missing', () => {
    const open: WorkedCase = {
      ...holds(),
      relations: [],
      status: 'open',
      note: 'no document says whether the 2019 design is the 2014 one'
    };
    expect(workedSchema.safeParse(open).success).toBe(true);
    expect(workedSchema.safeParse({ ...open, note: null }).success).toBe(false);
    expect(workedSchema.safeParse({ ...open, note: '' }).success).toBe(false);
  });
});

describe('readWorked and workedPairs', () => {
  it('reads the cases sorted by id and gives one known pair per relation', () => {
    const root = mkdtempSync(join(tmpdir(), 'worked-'));
    dirs.push(root);
    expect(readWorked(root)).toEqual([]);
    mkdirSync(join(root, 'reference/worked'), { recursive: true });
    const second = { ...holds(), id: 'w-0002' };
    writeFileSync(join(root, 'reference/worked/a.json'), JSON.stringify(second));
    writeFileSync(join(root, 'reference/worked/b.json'), JSON.stringify(holds()));
    const cases = readWorked(root);
    expect(cases.map((c) => c.id)).toEqual(['w-0001', 'w-0002']);
    const pairs = workedPairs([holds()]);
    expect(pairs).toEqual([
      {
        set: 'worked',
        label: 'replaced',
        a: 'case:2014-002033PRJ',
        b: 'case:2019-020740PRJ',
        expect: ['replaced']
      },
      {
        set: 'worked',
        label: 'same',
        a: 'case:2014-002033PRJ',
        b: 'permit:201505206759',
        expect: ['same']
      }
    ]);

    writeFileSync(join(root, 'reference/worked/c.json'), JSON.stringify({ ...holds(), id: '' }));
    expect(() => readWorked(root)).toThrow(CannotRun);
    try {
      readWorked(root);
    } catch (e) {
      expect((e as Error).message).toContain('reference/worked/c.json');
    }
  });
});

/** What is wrong with a set of worked cases in its form, one line per fault; none when it holds. */
function formFaults(cases: WorkedCase[]): string[] {
  const faults: string[] = [];
  const ids = new Set<string>();
  for (const c of cases) {
    if (ids.has(c.id)) faults.push(`${c.id}: id used twice`);
    ids.add(c.id);
    const held = new Set(c.records.map(thingKey));
    if (held.size !== c.records.length) faults.push(`${c.id}: a record is listed twice`);
    const placed = new Map<string, number>();
    for (const s of c.projects.flat()) placed.set(thingKey(s), (placed.get(thingKey(s)) ?? 0) + 1);
    for (const k of held)
      if (placed.get(k) !== 1) faults.push(`${c.id}: ${k} is in ${placed.get(k) ?? 0} projects`);
    for (const k of placed.keys())
      if (!held.has(k)) faults.push(`${c.id}: ${k} is in a project but not in records`);
    c.relations.forEach((r, i) => {
      for (const s of [r.a, r.b])
        if (!held.has(thingKey(s))) faults.push(`${c.id}: relation ${i} names ${thingKey(s)}`);
      if (!r.document?.url) faults.push(`${c.id}: relation ${i} has no document address`);
      if (r.quote.length < 1 || r.quote.length > 300)
        faults.push(`${c.id}: relation ${i} quotes ${r.quote.length} characters`);
    });
    if (c.status === 'holds' && c.relations.length === 0)
      faults.push(`${c.id}: holds with no relation`);
    for (const [path, value] of strings(c))
      if (path.at(-1) !== 'url' && redactText(value).text !== value)
        faults.push(`${c.id}: ${path.join('.')} holds a contact detail`);
  }
  return faults;
}

/** Every string in a value, with its path. */
function strings(v: unknown, path: string[] = []): [string[], string][] {
  if (typeof v === 'string') return [[path, v]];
  if (Array.isArray(v)) return v.flatMap((x, i) => strings(x, [...path, String(i)]));
  if (v && typeof v === 'object')
    return Object.entries(v).flatMap(([k, x]) => strings(x, [...path, k]));
  return [];
}

describe('the committed worked cases', () => {
  it('reads every committed worked case in the form, each record in one project', () => {
    const cases = readWorked(repoRoot);
    expect(cases.length).toBeGreaterThanOrEqual(12);
    expect(formFaults(cases)).toEqual([]);
  });

  it('names each fault of form a broken case has', () => {
    const c = holds();
    const broken: WorkedCase = {
      ...c,
      records: [...c.records, C1],
      projects: [
        [C1, P1],
        [C2, P1]
      ],
      relations: [
        { ...c.relations[0], b: { type: 'permit', id: '1' }, quote: 'x'.repeat(301) },
        { ...c.relations[1], quote: '' }
      ]
    };
    expect(formFaults([holds(), holds()])).toEqual(['w-0001: id used twice']);
    expect(formFaults([broken])).toEqual([
      'w-0001: a record is listed twice',
      'w-0001: permit:201505206759 is in 2 projects',
      'w-0001: relation 0 names permit:1',
      'w-0001: relation 0 quotes 301 characters',
      'w-0001: relation 1 quotes 0 characters'
    ]);
    expect(formFaults([{ ...c, relations: [] }])).toEqual(['w-0001: holds with no relation']);
  });

  it('names a contact detail anywhere in a case but the document address', () => {
    const c = holds();
    const email: WorkedCase = { ...c, note: 'papers went to someone@example.org' };
    const phone: WorkedCase = {
      ...c,
      relations: [{ ...c.relations[0], quote: 'call (415) 555-0100 for details' }, c.relations[1]]
    };
    const address: WorkedCase = {
      ...c,
      relations: [
        { ...c.relations[0], document: { ...doc, url: 'https://example.org/a@b.example.org' } },
        c.relations[1]
      ]
    };
    expect(formFaults([email])).toEqual(['w-0001: note holds a contact detail']);
    expect(formFaults([phone])).toEqual(['w-0001: relations.0.quote holds a contact detail']);
    expect(formFaults([address])).toEqual([]);
  });
});

// Each case that holds is a test of the committed grouping; it reads only the buckets its records
// fall in. An open case's grouping is no answer key.
/** The grouping test of one case, given how a record's project is found. */
function expectGroupedAsRead(c: WorkedCase, of: (s: Subject) => string | null): void {
  // A record with no project is not held: nulls must not pass as one project.
  for (const s of c.records) expect(of(s), `${c.id}: ${thingKey(s)} has no project`).not.toBeNull();
  for (const group of c.projects) expect(new Set(group.map(of)).size, c.title).toBe(1);
  expect(new Set(c.projects.map((g) => of(g[0]))).size).toBe(c.projects.length);
}

it('fails a case whose records the grouping does not hold', () => {
  expect(() => expectGroupedAsRead({ ...holds(), projects: [[C1, C2, P1]] }, () => null)).toThrow();
});

describe.each(readWorked(repoRoot).filter((c) => c.status === 'holds'))('worked case $id', (c) => {
  it('groups its records as the reader did', () => {
    expectGroupedAsRead(c, (s: Subject) => projectOf(dataDir(repoRoot), s));
  });

  it('gives each re-filing the relation its document states', () => {
    // same, part and unrelated are held by the grouping above; resumed against replaced is held here
    for (const r of c.relations.filter(
      (x) => x.relation === 'resumed' || x.relation === 'replaced'
    )) {
      const inEffect = linksBetween(dataDir(repoRoot), r.a, r.b).filter(
        (l) => !l.values.overruledBy
      );
      expect(
        inEffect.map((l) => l.values.relation),
        `${r.a.id} ${r.b.id}`
      ).toContain(r.relation);
    }
    expect(c.relations.length).toBeGreaterThan(0);
  });
});

it('gives every open case a note saying what is missing', () => {
  const open = readWorked(repoRoot).filter((c) => c.status === 'open');
  expect(open.every((c) => c.note)).toBe(true);
});
