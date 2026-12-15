import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim } from '../lib/claim';
import { repoRoot } from '../test/fixture';
import { claim, kase, permit } from '../group/fixture';
import { newPermit } from '../group/grouping-fixture';
import { groupHere, historyRepo } from './history-repo';
import { projectOfThing } from './read';
import { historyCommand } from './run';
import { claimLine, sampleHistoryCommand, sampleKeys, showHistoryCommand } from './show';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const NEW = 'datasf-permits-newcon';
const P1 = '201901010001';
const P2 = '201902020002';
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
  claim('datasf-planning-projects', kase('2018-000001PRJ'), 'filed', {
    day: '2018-01-01',
    field: 'open_date',
    measure: 'planning-cases'
  })
];

/** A written history of the fixture claims in a temporary folder. */
function written(): string {
  const root = mkdtempSync(join(tmpdir(), 'history-show-'));
  dirs.push(root);
  const dataDir = historyRepo(root, CLAIMS, { L1: '0001001' });
  groupHere(root, dataDir);
  const code = historyCommand({ repoRoot, dataDir, out: () => {}, err: () => {} });
  expect(code).toBe(0);
  return dataDir;
}
const dataDir = written();

function show(args: string[], fn = showHistoryCommand) {
  const out: string[] = [];
  const err: string[] = [];
  const code = fn({ dataDir, args, out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out, err };
}

describe('history show', () => {
  it('shows each event with the day picked, its support and every claim behind it', () => {
    const { code, out } = show([`permit:${P1}`]);
    expect(code).toBe(0);
    const text = out.join('\n');
    expect(text).toContain(`permit:${P1}  building  state delivered`);
    expect(text).toContain('lots 0001001');
    expect(text).toMatch(/issued {2}2019-03-01 {2}single {2}measures permit-desk/);
    // The picked claim is marked and printed with its source, field, day and measure.
    expect(text).toContain(`* ${NEW}#`);
    expect(text).toContain('issued_date');
    expect(text).toMatch(/certificate 2021-01-01 {2}homes 4/);
    expect(text).toMatch(/homes 4 {2}at first-certificate 2021-01-01/);
    expect(text).toContain('claims not used');
    expect(text).toContain('project permit:');
  });

  it('names no person: a claim line holds source, field, event, day, figures and measure', () => {
    const c = CLAIMS[0];
    expect(claimLine(c)).toBe(
      `${c.id}  ${c.row.source} ${c.field ?? '-'}  ${c.event} ${c.when && 'day' in c.when ? c.when.day : '-'}` +
        `${
          Object.keys(c.figures).length
            ? `  ${Object.keys(c.figures)
                .sort()
                .map((k) => `${k} ${c.figures[k]}`)
                .join(', ')}`
            : ''
        }  ${c.measure}`
    );
  });

  it('shows a project with its lines side by side, and a lot with the things on it in order', () => {
    const projectId = projectOfThing(dataDir, { type: 'permit', id: P1 })!;
    const project = show([`project:${projectId}`]);
    expect(project.code).toBe(0);
    const text = project.out.join('\n');
    expect(text).toContain(`project:${projectId}`);
    expect(text).toContain('homes, line by line (no one number)');
    expect(text).toContain('members ');
    expect(text).toContain(`permit:${P1}`);
    const lot = show(['lot:0001001']);
    expect(lot.code).toBe(0);
    expect(lot.out.join('\n')).toContain('things on it, in order 2');
  });

  it('exits 2 for a thing, project or lot the history does not hold, and for an argument it does not read', () => {
    for (const args of [
      ['permit:999'],
      ['project:nope'],
      ['lot:nope'],
      ['bogus'],
      [],
      [`permit:${P1}`, 'x']
    ]) {
      const { code, err, out } = show(args);
      expect(code).toBe(2);
      expect(err.length).toBeGreaterThan(0);
      expect(out).toEqual([]);
    }
  });
});

describe('history sample', () => {
  const keys = ['permit:1', 'permit:2', 'permit:3', 'permit:4', 'case:5', 'case:6'];

  it('draws the same keys from the same list and by the hash of each key, whatever the list order', () => {
    expect(sampleKeys(keys, 3)).toEqual(sampleKeys(keys, 3));
    expect(sampleKeys([...keys].reverse(), 3)).toEqual(sampleKeys(keys, 3));
    expect(sampleKeys(keys, 2)).toEqual(sampleKeys(keys, 3).slice(0, 2));
    expect(sampleKeys(keys, 10).sort()).toEqual([...keys].sort());
  });

  it('prints the same sample twice, states its rule and shows each thing whole', () => {
    const first = show(['--count', '2'], sampleHistoryCommand);
    const second = show(['--count', '2'], sampleHistoryCommand);
    expect(first.code).toBe(0);
    expect(first.out).toEqual(second.out);
    expect(first.out[0]).toMatch(
      /^sample: the first 2 of \d+ resolved things by the sha-256 of their key$/
    );
    expect(first.out.filter((l) => /^(permit|case|building):/.test(l))).toHaveLength(2);
  });

  it('refuses an argument it does not read', () => {
    expect(show(['--seed', '3'], sampleHistoryCommand).code).toBe(2);
    expect(show(['--count', '0'], sampleHistoryCommand).code).toBe(2);
  });
});
