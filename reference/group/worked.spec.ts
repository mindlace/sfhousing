import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import type { Subject } from '../lib/claim';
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
