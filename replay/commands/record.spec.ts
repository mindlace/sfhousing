import { expect, it, vi } from 'vitest';
import type { ReplayedHistory } from '../lib/form';
import { run } from './record';

const held = vi.hoisted(() => ({ floor: null as null | Partial<ReplayedHistory> }));
vi.mock('../record/read', async () => {
  const { building, historyOf } = await import('../test/make');
  const events = { authorised: '2005-03-01' };
  const things = [
    building({ events }),
    building({ events }),
    building({ kind: 'demolition', events })
  ];
  return { readRecord: () => historyOf(things) };
});
vi.mock('../record/sites', async () => {
  const { historyOf } = await import('../test/make');
  const { approval, job } = await import('../test/work');
  const jobs = [job({ events: { completed: '2010-01-01' } })];
  const officeApprovals = [approval({ when: '2006-01-01' }), approval({ when: '2007-01-01' })];
  return {
    theRecord: () => ({ history: historyOf([], held.floor ?? { jobs, officeApprovals }) })
  };
});

it('prints the things of the record by kind, its jobs and its office approvals', async () => {
  const out: string[] = [];
  expect(await run([], { out: (l) => out.push(l), err: () => {} })).toBe(0);
  expect(out).toEqual([
    'record: 2005-01-01 to 2025-12-31, 3 projects',
    'planning-case: 0',
    'building: 2',
    'alteration: 0',
    'demolition: 1',
    'permits that may add floor or change a use: 1',
    'office approvals: 2'
  ]);
});

it('says nothing of jobs and approvals a record does not hold, never 0', async () => {
  held.floor = {};
  const out: string[] = [];
  await run([], { out: (l) => out.push(l), err: () => {} });
  expect(out.slice(-2)).toEqual([
    'permits that may add floor or change a use: -',
    'office approvals: -'
  ]);
});
