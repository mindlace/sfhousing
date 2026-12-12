import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureInput } from '../test/fixture';
import { devPipelineReader } from './dev-pipeline';

const body = readFileSync(
  join(import.meta.dirname, '../test/fixtures/datasf-dev-pipeline.json'),
  'utf8'
);
const run = (text: string) =>
  devPipelineReader.read(fixtureInput('datasf-dev-pipeline', [{ name: 'p.json', body: text }]));
const row = () => (JSON.parse(body) as Record<string, string>[])[0];

describe('devPipelineReader', () => {
  it('reads the pipeline row about its case, with the entitlement from Planning', async () => {
    const r = await run(body);
    expect(r.rows).toBe(1);
    expect(r.skipped).toEqual({});
    const c = r.claims;
    expect(c.every((x) => x.about.type === 'case' && x.about.id === '2020-001009PRJ')).toBe(true);
    expect(c.find((x) => x.event === 'status')).toMatchObject({
      when: { day: '2023-11-29' },
      measure: 'permit-desk',
      row: { key: '2020-001009PRJ' },
      values: {
        status: 'BP Issued',
        name: '740 Francisco Street',
        caseNo: '2020-001009PRJ',
        bpaNo: '201912311059'
      },
      figures: {
        newHomes: 1,
        existingHomes: 1,
        proposedHomes: 2,
        completedNewHomes: 0,
        netHomes: 1
      }
    });
    expect(c.find((x) => x.event === 'entitled')).toMatchObject({
      when: { day: '2022-10-18' },
      measure: 'planning-cases'
    });
    expect(c.filter((x) => x.event === 'link').map((x) => x.link)).toEqual([
      { type: 'permit', id: '201912311059' },
      { type: 'lot', id: '0044002A' }
    ]);
  });

  it('falls back to the permit, then the lot, and does not link a subject to itself', async () => {
    const noCase = (await run(JSON.stringify([{ ...row(), case_no: '' }]))).claims;
    expect(noCase.every((x) => x.about.type === 'permit' && x.about.id === '201912311059')).toBe(
      true
    );
    expect(noCase.filter((x) => x.event === 'link').map((x) => x.link)).toEqual([
      { type: 'lot', id: '0044002A' }
    ]);
    const lotOnly = (await run(JSON.stringify([{ ...row(), case_no: '', bpa_no: '' }]))).claims;
    expect(lotOnly.every((x) => x.about.type === 'lot' && x.about.id === '0044002A')).toBe(true);
    expect(lotOnly.some((x) => x.event === 'link')).toBe(false);
  });

  it('counts a row with no case, permit or lot as skipped', async () => {
    const r = await run(JSON.stringify([{ ...row(), case_no: '', bpa_no: '', blklot: ' ' }]));
    expect(r.rows).toBe(1);
    expect(r.skipped).toEqual({ 'no-id': 1 });
    expect(r.claims).toEqual([]);
  });
});
