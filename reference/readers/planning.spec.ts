import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureInput } from '../test/fixture';
import { planningProjectsReader, planningRecordsReader, planningReviewReader } from './planning';

const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, '../test/fixtures', name), 'utf8');
const run = (reader: typeof planningProjectsReader, body: string) =>
  reader.read(fixtureInput(reader.id, [{ name: 'p.json', body }]));
const projects = () => run(planningProjectsReader, fixture('datasf-planning-projects.json'));
const records = () => run(planningRecordsReader, fixture('datasf-planning-records.json'));
const review = () => run(planningReviewReader, fixture('datasf-planning-review.json'));
const tagOf = (id: string) => /:\d+:(.*)$/.exec(id)?.[1];

describe('planningProjectsReader', () => {
  it('links a case to each permit it names and to its lot', async () => {
    const c = (await projects()).claims.filter((x) => x.about.id === '2015-000453PRJ');
    expect(c.every((x) => x.about.type === 'case')).toBe(true);
    expect(c.filter((x) => x.event === 'link').map((x) => x.link)).toEqual([
      { type: 'permit', id: '201511021443' },
      { type: 'permit', id: '201606018846' },
      { type: 'permit', id: '201606018851' },
      { type: 'lot', id: '3953002' }
    ]);
    expect(c.filter((x) => x.event === 'link').map((x) => tagOf(x.id))).toEqual([
      'link:permit:0',
      'link:permit:1',
      'link:permit:2',
      'link:lot'
    ]);
    expect(c.find((x) => x.event === 'filed')?.when).toEqual({ day: '2015-01-14' });
    expect(c.find((x) => x.event === 'closed')).toMatchObject({
      when: { day: '2016-10-05' },
      values: { status: 'Closed' },
      measure: 'planning-cases'
    });
    const status = c.find((x) => x.event === 'status');
    expect(status?.when).toBeNull();
    expect(status?.figures).toEqual({ proposedHomes: 127, existingHomes: 0, affordableHomes: 25 });
    expect(status?.values).toMatchObject({ status: 'Closed', address: '88 ARKANSAS ST 94107' });
    expect(status?.values.newConstruction).toBe('CHECKED');
  });

  it('keeps a decision with no day in the row claim and makes no decided claim', async () => {
    const r = await projects();
    const c = r.claims.filter((x) => x.about.id === '2025-012220PRJ');
    expect(r.rows).toBe(2);
    expect(r.skipped).toEqual({});
    expect(c.some((x) => x.event === 'decided')).toBe(false);
    expect(c.find((x) => x.event === 'status')?.values.decision).toBe('Approved');
    expect(c.filter((x) => x.event === 'status')).toHaveLength(1);
  });

  it('makes a decided claim when the row has the decision day', async () => {
    const rows = JSON.parse(fixture('datasf-planning-projects.json')) as Record<string, string>[];
    const dated = JSON.stringify([
      { ...rows[0], project_decision_date: '2026-03-02T00:00:00.000' }
    ]);
    const c = (await run(planningProjectsReader, dated)).claims.find((x) => x.event === 'decided');
    expect(c).toMatchObject({ when: { day: '2026-03-02' }, values: { decision: 'Approved' } });
  });

  it('counts a row with no record id as skipped', async () => {
    const rows = JSON.parse(fixture('datasf-planning-projects.json')) as Record<string, string>[];
    const r = await run(planningProjectsReader, JSON.stringify([{ ...rows[0], record_id: ' ' }]));
    expect(r.rows).toBe(1);
    expect(r.skipped).toEqual({ 'no-id': 1 });
    expect(r.claims).toEqual([]);
  });
});

describe('planningRecordsReader', () => {
  it('links a record to its parent case and its lot', async () => {
    const r = await records();
    expect(r.rows).toBe(1);
    const c = r.claims;
    expect(c.find((x) => x.event === 'status')).toMatchObject({
      about: { type: 'case', id: '2025-011783ENV' },
      when: null,
      values: { recordType: 'ENV', status: 'Under Review', parentId: '2025-011783PRJ' }
    });
    expect(c.find((x) => x.event === 'filed')?.when).toEqual({ day: '2025-12-31' });
    expect(c.some((x) => x.event === 'closed')).toBe(false);
    expect(c.filter((x) => x.event === 'link').map((x) => x.link)).toEqual([
      { type: 'case', id: '2025-011783PRJ' },
      { type: 'lot', id: '4244003' }
    ]);
    expect(c.map((x) => tagOf(x.id))).toEqual(['status', 'filed', 'link:parent', 'link:lot']);
  });
});

describe('planningRecordsReader parents', () => {
  // A fixture row with parent_id set to a form the real extract has (10211_ENF on 1994.633C etc.).
  const withParent = (parent: string) => {
    const rows = JSON.parse(fixture('datasf-planning-records.json')) as Record<string, string>[];
    return run(planningRecordsReader, JSON.stringify([{ ...rows[0], parent_id: parent }]));
  };

  it('links a parent id no case form reads, as written', async () => {
    const r = await withParent(' 10211_ENF ');
    const link = r.claims.find((x) => tagOf(x.id) === 'link:parent');
    expect(link?.link).toEqual({ type: 'case', id: '10211_ENF' });
    expect(link?.event).toBe('link');
    expect(r.claims.find((x) => x.event === 'status')?.values.parentId).toBe('10211_ENF');
  });

  it('makes no parent link when parent_id is empty', async () => {
    const r = await withParent('  ');
    expect(r.claims.some((x) => tagOf(x.id) === 'link:parent')).toBe(false);
  });
});

describe('planningReviewReader', () => {
  it('keeps both review milestones, and the row with none at the end', async () => {
    const r = await review();
    expect(r.rows).toBe(2);
    expect(r.skipped).toEqual({});
    const a = r.claims.filter((x) => x.about.id === '2021-000987PRJ');
    expect(a.map((x) => [x.event, x.when, x.values])).toEqual([
      ['milestone', { day: '2021-02-09' }, { milestone: 'accepted_date' }],
      ['milestone', { day: '2022-02-08' }, { milestone: 'approval' }]
    ]);
    expect(a[0].row.key).toBe('2021-000987PRJ');
    expect(a[0].measure).toBe('planning-cases');
    const b = r.claims.filter((x) => x.about.id === '2021-000906PRJ');
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({
      when: { day: '2021-03-01' },
      values: { milestone: 'accepted_date' }
    });
    expect(r.claims.filter((x) => x.row.row === 1)).toHaveLength(1);
  });
});
