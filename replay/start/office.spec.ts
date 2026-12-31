import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { duringRun } from '../lib/during-run';
import { officeLimit } from '../law/office-limit';
import { OFFICE_LIST_PATH, readOfficeList } from '../record/office';
import { building } from '../test/make';
import { HELD_PATH, heldApprovals, LOST_PATH, officeOpening, type HeldApproval } from './office';

const REPO = resolve(import.meta.dirname, '../..');

const opening = officeOpening(REPO, []);
const held = heldApprovals(REPO);
const heldThen = held.filter((h) => h.heldOnTheDay !== 'no');
const sum = (rows: HeldApproval[], part: 'small' | 'large') =>
  rows.filter((h) => h.part === part).reduce((total, h) => total + h.squareFeet, 0);
/** 1700 Owens, approved in 2002 and counted by the City only from 2008. */
const COUNTED_LATER = '2002.0300';
const ofCase = (id: string) => opening.approved.filter((a) => a.id.endsWith(`:${id}`));

/** A folder with the three files, the one read by an agent changed, or one text of the City's list. */
function rootWith(change: (rows: HeldApproval[]) => HeldApproval[], was = '', is = was): string {
  const root = mkdtempSync(join(tmpdir(), 'replay-opening-'));
  onTestFinished(() => rmSync(root, { recursive: true }));
  for (const path of [OFFICE_LIST_PATH, LOST_PATH, HELD_PATH]) {
    const text = readFileSync(join(REPO, path), 'utf8');
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(
      join(root, path),
      path === HELD_PATH
        ? JSON.stringify(change(JSON.parse(text) as HeldApproval[]))
        : text.replace(was, is)
    );
  }
  return root;
}

describe('the office balance of 1 January 2005', () => {
  it('opens with the printed balance less what was still held', () => {
    expect(opening.day).toBe('2005-01-01');
    // The City prints 919,660 and 2,409,164, without the approvals taken back since, nor one that
    // it counts in a row of 2008.
    expect(opening.smallSqft).toBe(919_660 - sum(heldThen, 'small'));
    expect(opening.largeSqft).toBe(2_409_164 - sum(heldThen, 'large') - 160_100);
    expect([opening.smallSqft, opening.largeSqft]).toEqual([314_714, 385_861]);
  });

  it('gives back to the printed balance when every approval held is revoked', () => {
    const limit = officeLimit(opening);
    for (const h of heldThen) {
      const [approved, ...more] = ofCase(h.caseMeant ?? h.case);
      expect(more).toEqual([]);
      expect(approved).toMatchObject({ netSqft: h.squareFeet, part: h.part });
      limit.revoke(approved.id);
    }
    limit.revoke(ofCase(COUNTED_LATER)[0].id);
    expect(limit.left()).toEqual({ smallSqft: 919_660, largeSqft: 2_409_164 });
  });

  it('holds 337,010 square feet as lost', () => {
    expect(opening.lostSqft).toBe(337_010);
  });

  it('tells an engine nothing of what becomes of an approval', () => {
    expect(Object.keys(opening).sort()).toEqual([
      'approved',
      'day',
      'largeSqft',
      'lostSqft',
      'smallSqft'
    ]);
    for (const a of opening.approved) {
      expect(Object.keys(a).sort()).toEqual(['id', 'netSqft', 'part', 'project']);
      // One form of id and one order for all, whether taken back later or built.
      expect(a.id).toMatch(/^office:(199\d|200[0-3])-\d{4}:\S/);
    }
    const ids = opening.approved.map((a) => a.id);
    expect(ids).toEqual([...ids].sort());
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('holds 350 Bush, approved in 2001 and finished in 2019, and not 101 Second, finished before', () => {
    expect(ofCase('2000.541')).toEqual([
      { id: 'office:2001-2002:2000.541', netSqft: 344_500, part: 'large', project: null }
    ]);
    expect(ofCase('1997.484')).toEqual([]);
    // Nor what had been taken back by the day, or was approved after it.
    expect(ofCase('1994.105')).toEqual([]);
    expect(ofCase('2005.0106')).toEqual([]);
    expect(opening.approved).toHaveLength(heldThen.length + 1 + 14);
  });

  it('holds an approval the City counts in a later row, by the size its own row tells', () => {
    expect(ofCase(COUNTED_LATER)).toEqual([
      { id: 'office:2001-2002:2002.0300', netSqft: 160_100, part: 'large', project: null }
    ]);
    // It is the only one printed at 0 before the day.
    const before = readOfficeList(REPO).rows.filter(
      (r) => r.entry === 'counted-elsewhere' && r.period < '2004-2005'
    );
    expect(before.map((r) => r.caseId)).toEqual([COUNTED_LATER]);
  });

  it('holds of First & Howard what was not built: its third building was finished in 2003', () => {
    expect(ofCase('1998.902').map((a) => [a.id, a.netSqft])).toEqual([
      ['office:1999-2000:1998.902', 460_000 + 178_000],
      ['office:2000-2001:1998.902', 295_000]
    ]);
    const root = rootWith((rows) => rows, '216,000 gsf office - 200006172952', '200006172952');
    expect(() => officeOpening(root, [])).toThrow(
      '1998.902 was built in part by 2005, and nothing says how much'
    );
  });

  it('names the project under way that holds the case', () => {
    const bush = building({
      id: 'case:2000.541',
      kind: 'planning-case',
      events: { filed: '2000-05-01' }
    });
    const { approved } = officeOpening(REPO, [{ id: 'project:bush', things: [bush] }]);
    expect(approved.filter((a) => a.project !== null)).toEqual([
      expect.objectContaining({ id: 'office:2001-2002:2000.541', project: 'project:bush' })
    ]);
  });

  it('names the project of the case meant, where the list has the number of another', () => {
    const underWay = ['2000.122', '2000.1215'].map((id) => ({
      id: `project:${id}`,
      things: [
        building({ id: `case:${id}`, kind: 'planning-case', events: { filed: '2000-11-20' } })
      ]
    }));
    const { approved } = officeOpening(REPO, underWay);
    expect(approved.flatMap((a) => (a.project === null ? [] : [[a.id, a.project]]))).toEqual([
      ['office:2000-2001:2000.1215', 'project:2000.1215'] // 48 Tehama
    ]);
  });

  it('refuses to read as an engine runs', () => {
    expect(() => duringRun(() => officeOpening(REPO, []))).toThrow(
      'an engine may not read this as it runs'
    );
  });
});

describe('the approvals read by an agent', () => {
  it('are the 31 approved before 2005 that the City no longer counts, each with its words', () => {
    expect(held).toHaveLength(31);
    const notSaid = held.filter((h) => h.heldOnTheDay === 'not-said').map((h) => h.address);
    expect(notSaid).toEqual(['150 Powell', '201 Second', '535 Mission']);
  });

  it.each<[string, (rows: HeldApproval[]) => HeldApproval[], string]>([
    ['a missing one', (rows) => rows.slice(1), '1988.287 has no row'],
    ['one twice', (rows) => [...rows, rows[0]], '1988.287 is there twice'],
    [
      'one of another size',
      (rows) => [{ ...rows[0], squareFeet: 1 }, ...rows.slice(1)],
      '1988.287 is not as the list has it'
    ],
    [
      'one of another case',
      (rows) => [{ ...rows[0], case: '2005.0106' }, ...rows.slice(1)],
      '2005.0106 is not as the list has it'
    ],
    [
      'one in the other part',
      (rows) => [{ ...rows[0], part: 'large' }, ...rows.slice(1)],
      '1988.287 is in the large part, with 39000 square feet'
    ]
  ])('are refused with %s', (_what, change, message) => {
    const root = rootWith(change);
    expect(() => heldApprovals(root)).toThrow(message);
  });
});
