import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { duringRun } from '../lib/during-run';
import type { Project, Thing } from '../lib/form';
import { building, type NamedEvents } from '../test/make';
import { OFFICE_LIST_PATH, officeApprovals } from './office';

const REPO = resolve(import.meta.dirname, '../..');

const planningCase = (id: string): Thing =>
  building({ id: `case:${id}`, kind: 'planning-case', events: { filed: '2004-01-01' } });
/** A project of the case and what was done under it. */
const projectOf = (id: string, ...things: Thing[]): Project => ({
  id: `project:${id}`,
  things: [planningCase(id), ...things]
});
const finished = (events: NamedEvents, kind: Thing['kind'] = 'building'): Thing =>
  building({ kind, events });

const all = officeApprovals(REPO, []);
const byId = (id: string, from = all) => from.find((a) => a.id === id);

/** A folder that holds the City's list with one text put in place of another. */
function listWith(was: string, is: string): string {
  const root = mkdtempSync(join(tmpdir(), 'replay-office-'));
  onTestFinished(() => rmSync(root, { recursive: true }));
  const text = readFileSync(join(REPO, OFFICE_LIST_PATH), 'utf8');
  if (!text.includes(was)) throw new Error(`the list has no ${was}`);
  mkdirSync(dirname(join(root, OFFICE_LIST_PATH)), { recursive: true });
  writeFileSync(join(root, OFFICE_LIST_PATH), text.replace(was, is));
  return root;
}

describe('the office approvals', () => {
  it('holds each approval of the list once', () => {
    // 117 rows approved, less the Alexandria District of 2008; the four of the district's five from
    // this period on, and one status without a row.
    expect(all).toHaveLength(121);
    expect(new Set(all.map((a) => a.id)).size).toBe(121);
  });

  it('counts one that went from the small part to the large in two, each on its own day', () => {
    const said = (id: string) => {
      const { when, netSqft, part, built, givenBack } = byId(id)!;
      return [when.when, netSqft, part, built, givenBack];
    };
    const moves: [address: string, small: string, large: string, whole: number][] = [
      ['30 Van Ness', 'small-2019-2020-5', 'large-2024-2025-6', 70_000],
      ['530 Sansome', 'small-2020-2021-7', 'large-2024-2025-7', 420_000],
      ['1450 Owens', 'small-2020-2021-1', 'large-2025-2026-6', 518_242],
      ['120 Stockton', 'small-2017-2018-2', 'large-2025-2026-7', 111_660]
    ];
    expect(moves.map(([address, small, large]) => [address, said(small), said(large)])).toEqual([
      [
        '30 Van Ness',
        ['2020-05-21', 49_999, 'small', null, null],
        ['2024-11-07', 20_001, 'large', null, null]
      ],
      [
        '530 Sansome',
        ['2021-08-31', 40_500, 'small', null, null],
        ['2025-07-17', 379_500, 'large', null, null]
      ],
      // The Alexandria District took it in; its row has no day.
      [
        '1450 Owens',
        ['2020-11-19', 49_999, 'small', '2025', null],
        ['2026', 468_243, 'large', null, null]
      ],
      // The part of 2018 was finished; the list says nothing yet of what was added.
      [
        '120 Stockton',
        ['2018-06-04', 49_999, 'small', '2024', null],
        ['2025-12-04', 61_661, 'large', null, null]
      ]
    ]);
    for (const [, small, large, whole] of moves) {
      expect(byId(small)!.netSqft + byId(large)!.netSqft).toBe(whole);
    }
  });

  it('puts 40,500 square feet of 530 Sansome in 2021 and 379,500 in 2025, in one project', () => {
    const projects = [projectOf('2019-017481PRJ'), projectOf('2024-007066PRJ')];
    const sansome = officeApprovals(REPO, projects).filter((a) => a.project !== null);
    const inYear = (year: string) =>
      sansome.filter((a) => a.when.when.startsWith(year)).reduce((sum, a) => sum + a.netSqft, 0);
    expect([inYear('2021'), inYear('2025')]).toEqual([40_500, 379_500]);
    expect(sansome.map((a) => a.project)).toEqual(Array(2).fill('project:2024-007066PRJ'));
  });

  it('gives both parts of a move the ending of the whole', () => {
    // 530 Sansome, were it complete, or taken back.
    const parts = (was: string, is: string) => {
      const changed = officeApprovals(listWith(was, is), []);
      return ['small-2020-2021-7', 'large-2024-2025-7'].map((id) => byId(id, changed)!);
    };
    const status = '"motion": "21779",\n      "status": ';
    const complete = parts(
      `${status}"approved",\n      "completed": []`,
      `${status}"complete",\n      "completed": [2026]`
    );
    expect(complete.map((a) => a.built)).toEqual(['2026', '2026']);
    const entry = (id: string, kind: string) =>
      `"caseId": "${id}PRJ",\n      "printedCase": "${id}",\n      "squareFeet": 555390,\n      "entry": "${kind}"`;
    const revoked = parts(entry('2025-007507', 'approved'), entry('2024-007066', 'revoked'));
    expect(revoked.map((a) => a.givenBack)).toEqual(['2026-09-10', '2026-09-10']);
  });

  it('refuses a move that adds nothing', () => {
    const root = listWith('"squareFeet": 111660', '"squareFeet": 49999');
    expect(() => officeApprovals(root, [])).toThrow('small-2025-2026-2 adds nothing');
  });

  it('holds the approvals a later row adds up, and not that row', () => {
    // The Alexandria District of 2008; the fifth, 1700 Owens, is of 2002.
    expect(byId('large-2007-2008-4')).toBe(undefined);
    const five = all.filter((a) => /^large-2006-2007-[1-4]$/.test(a.id));
    expect(five.map((a) => [a.id, a.when.when, a.netSqft, a.built])).toEqual([
      ['large-2006-2007-1', '2007', 158_500, '2009'], // 1500 Owens
      ['large-2006-2007-2', '2007', 228_000, '2016'], // 1600 Owens
      ['large-2006-2007-3', '2007', 373_487, '2009'], // 1455 Third and two more
      ['large-2006-2007-4', '2007', 202_893, '2021'] // 1515 Third
    ]);
    expect(five.reduce((sum, a) => sum + a.netSqft, 160_100)).toBe(1_122_980);
    expect(all.some((a) => a.id === 'large-2001-2002-6')).toBe(false);
  });

  it('keeps a row that is not the sum of the approvals that name it', () => {
    const kept = officeApprovals(listWith('"squareFeet": 1122980', '"squareFeet": 1122981'), []);
    expect(byId('large-2007-2008-4', kept)!.netSqft).toBe(1_122_981);
    expect(byId('large-2006-2007-1', kept)).toBe(undefined);
  });

  it('takes the day of one of these from its case, or its office case, inside its period', () => {
    const dated = (id: string, entitled: string) => {
      const approved = building({ id: `case:${id}`, kind: 'planning-case', events: { entitled } });
      const projects = [{ id: 'project:1', things: [approved] }];
      return byId('large-2006-2007-3', officeApprovals(REPO, projects))!.when;
    };
    const day = { name: 'entitled', when: '2007-03-22', also: [] };
    expect(dated('2006.1509', '2007-03-22')).toEqual(day);
    expect(dated('2006.1509B', '2007-03-22')).toEqual(day);
    expect(dated('2006.1509', '2007-10-17').when).toBe('2007');
    expect(dated('2006.1509', '2006-10-16').when).toBe('2007');
  });

  it('dates an approval with no day by its period, with the other year beside it', () => {
    const { when, project, built } = byId('small-2007-2008-1')!; // 654 Minnesota, which has no case
    expect(when).toEqual({ name: 'entitled', when: '2008', also: ['2007'] });
    expect({ project, built }).toEqual({ project: null, built: '2009' });
    expect(byId('small-2004-2005-1')!.when).toEqual({
      name: 'entitled',
      when: '2005-07-28',
      also: []
    });
  });

  it('says which were taken back in 2019 to 2020', () => {
    const back = all.filter((a) => a.givenBack === '2020');
    expect(back.map((a) => [a.id, a.netSqft, a.becameHomes])).toEqual([
      ['large-2007-2008-1', 76_500, false], // 100 California
      ['large-2011-2012-5', 101_982, false], // 185 Berry
      ['large-2011-2012-7', 72_600, false], // 601 Townsend
      ['large-2013-2014-1', 56_459, false] // 300 California
    ]);
    // The fifth row of that period takes back a part of 350 Rhode Island, approved in 2000.
    expect(all.filter((a) => a.id.startsWith('large-1999'))).toEqual([]);
  });

  it('holds one approval the City counts no more and lists in no year: 110 The Embarcadero', () => {
    expect(all.filter((a) => a.givenBack !== null && a.givenBack !== '2020')).toEqual([
      {
        id: 'does-not-count-2006.1294',
        project: null,
        when: { name: 'entitled', when: '2009', also: ['2008'] },
        netSqft: 41_940,
        part: 'small',
        built: null,
        givenBack: '2009-12-30',
        becameHomes: false
      }
    ]);
  });

  it('counts an approval rescinded and given anew by the new one', () => {
    const anew = officeApprovals(REPO, [projectOf('2009.0885')]).filter(
      (a) => a.project === 'project:2009.0885'
    );
    expect(anew.map((a) => [a.id, a.when.when, a.built])).toEqual([
      ['large-2012-2013-4', '2013-05-23', '2019'] // 1100 Van Ness
    ]);
  });

  it('puts the approvals out of the reserves in the large part', () => {
    const reserve = all.filter((a) => a.id.includes('reserve'));
    expect(reserve).toHaveLength(5);
    expect(new Set(reserve.map((a) => a.part))).toEqual(new Set(['large']));
  });

  it("takes the day it was finished from its case's project, in the year the City gives", () => {
    // 660 Alabama, complete in 2011.
    const built = (...things: Thing[]) => {
      const found = byId(
        'small-2009-2010-1',
        officeApprovals(REPO, [projectOf('2009.0847', ...things)])
      )!;
      expect(found.project).toBe('project:2009.0847');
      return found.built;
    };
    expect(built()).toBe('2011');
    expect(built(finished({ completed: '2012-02-01' }))).toBe('2011');
    expect(built(finished({ completed: '2011' }))).toBe('2011');
    expect(built(finished({ completed: '2011-03-01' }, 'demolition'))).toBe('2011');
    expect(
      built(
        finished({ completed: '2011-06-01' }, 'alteration'),
        finished({ certificate: '2011-05-01', completed: '2011-08-01' })
      )
    ).toBe('2011-05-01');
  });

  it('says that the site of one given back went to homes, where the City does', () => {
    const root = listWith('Application withdrawn and case', 'Converted to residential and case');
    expect(byId('does-not-count-2006.1294', officeApprovals(root, []))).toMatchObject({
      givenBack: '2009-12-30',
      becameHomes: true
    });
  });

  it('refuses to read as an engine runs', () => {
    expect(() => duringRun(() => officeApprovals(REPO, []))).toThrow(
      'an engine may not read this as it runs'
    );
  });
});
