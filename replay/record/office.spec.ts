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
  it('counts an approval that went from the small part to the large one once', () => {
    // 117 rows approved and one status without a row, less the four that moved.
    expect(all).toHaveLength(114);
    expect(new Set(all.map((a) => a.id)).size).toBe(114);
    const moved = all.filter((a) => /^large-202[45]-/.test(a.id) && a.when.when < '2024');
    expect(moved.map((a) => [a.id, a.when.when, a.netSqft, a.part, a.built])).toEqual([
      ['large-2024-2025-6', '2020-05-21', 70_000, 'large', null], // 30 Van Ness
      ['large-2024-2025-7', '2021-08-31', 420_000, 'large', null], // 530 Sansome
      ['large-2025-2026-6', '2020-11-19', 518_242, 'large', '2025'], // 1450 Owens
      ['large-2025-2026-7', '2018-06-04', 111_660, 'large', '2024'] // 120 Stockton
    ]);
    for (const small of ['small-2019-2020-5', 'small-2020-2021-7'])
      expect(byId(small)).toBe(undefined);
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
