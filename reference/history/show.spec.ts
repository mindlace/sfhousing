import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim } from '../lib/claim';
import { repoRoot } from '../test/fixture';
import { claim, kase, permit } from '../group/fixture';
import { newPermit } from '../group/grouping-fixture';
import { groupHere, historyRepo } from './history-repo';
import { readingClaim } from './imagery-fixture';
import { holds, spaceRepo, useRow, writeHistory } from './space-fixture';
import { imageryOfSite, imageryOfThing, projectOfThing } from './read';
import { historyCommand } from './run';
import {
  claimLine,
  DEFAULT_SEED,
  sampleHistoryCommand,
  sampleKeys,
  showHistoryCommand
} from './show';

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
  }),
  ...(
    [
      ['2017-06-01', 'overgrown', 'not-seen'],
      ['2018-06-01', 'bare', 'not-seen'],
      ['2020-06-01', 'structure-unfinished', 'seen']
    ] as const
  ).map(([when, ground, work], n) =>
    readingClaim({ site: '0001001', n, when, ground, work, siteBuildings: [P1] })
  )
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

  it('prints a claim as one line: id, source, field, event, day, figures, measure and values', () => {
    const c = claim('datasf-unit-completions', permit('1'), 'certificate', {
      day: '2021-01-01',
      field: 'date_issued',
      figures: { homes: 4, units: 2 },
      values: { documentType: 'CFC', status: 'final' }
    });
    expect(claimLine(c)).toBe(
      `${c.id}  datasf-unit-completions date_issued  certificate 2021-01-01  homes 4, units 2  permit-desk  documentType=CFC status=final`
    );
    const bare = claim('datasf-unit-completions', permit('1'), 'certificate', {});
    expect(claimLine(bare)).toBe(
      `${bare.id}  datasf-unit-completions -  certificate -  permit-desk`
    );
    const long = claim('x', permit('1'), 'certificate', { values: { note: 'n'.repeat(200) } });
    expect(claimLine(long)).toContain(`note=${'n'.repeat(120)}...`);
  });

  it('prints every unused claim as a claim line, none capped', () => {
    const text = show([`permit:${P1}`]).out.join('\n');
    const unused = text.split('claims not used')[1].split('\n');
    const reasons = unused.filter((l) => /^ {4}[a-z-]+ \d+/.test(l));
    expect(reasons.length).toBeGreaterThan(0);
    for (const r of reasons) {
      const n = Number(/ (\d+)/.exec(r)![1]);
      const lines = unused
        .slice(unused.indexOf(r) + 1)
        .findIndex((l) => /^ {4}[a-z-]+ \d+/.test(l));
      const body = unused.slice(
        unused.indexOf(r) + 1,
        lines < 0 ? undefined : unused.indexOf(r) + 1 + lines
      );
      expect(body.filter((l) => l.startsWith('      ')).length).toBe(n);
    }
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

describe('history show, image events', () => {
  it("shows a thing's image events with both ends", () => {
    const { code, out } = show([`permit:${P1}`]);
    expect(code).toBe(0);
    const text = out.join('\n');
    expect(text).toContain('  image events 3');
    expect(text).toMatch(/site-cleared {2}after 2017-06-01 {2}by 2018-06-01 {2}site 0001001/);
    expect(text).toMatch(/work-seen {2}after 2018-06-01 {2}by 2020-06-01 {2}site 0001001/);
    expect(text).toContain('against permit no-permit-day');
    // The readings behind each end are printed as claim lines.
    expect(text).toContain('hand-imagery#0001001~2:reading  hand-imagery ground  image-reading');
    const other = show([`permit:${P2}`]).out.join('\n');
    expect(other).toContain('  image events 0');
  });

  it("reads a site's imagery item and a thing's image events from their buckets", () => {
    expect(imageryOfSite(dataDir, '0001001')?.id).toBe('imagery#0001001');
    expect(imageryOfSite(dataDir, '0009009')).toBeNull();
    expect(imageryOfThing(dataDir, permit(P1)).map((i) => i.values.event)).toEqual([
      'site-cleared',
      'work-seen',
      'structure-seen'
    ]);
    expect(imageryOfThing(dataDir, permit(P2))).toEqual([]);
  });
});

describe('history sample', () => {
  const keys = ['permit:1', 'permit:2', 'permit:3', 'permit:4', 'case:5', 'case:6'];

  it('draws the same keys for the same seed, others for another, whatever the list order', () => {
    expect(sampleKeys(keys, 3, 'a')).toEqual(sampleKeys(keys, 3, 'a'));
    expect(sampleKeys([...keys].reverse(), 3, 'a')).toEqual(sampleKeys(keys, 3, 'a'));
    expect(sampleKeys(keys, 3, 'a')).not.toEqual(sampleKeys(keys, 3, 'b'));
    expect(sampleKeys(keys, 2, 'a')).toEqual(sampleKeys(keys, 3, 'a').slice(0, 2));
    expect(sampleKeys(keys, 10, 'a').sort()).toEqual([...keys].sort());
  });

  it('prints the same sample twice, states the seed and the rule, and shows each thing whole', () => {
    const first = show(['--seed', 'by eye', '--count', '2'], sampleHistoryCommand);
    const second = show(['--seed', 'by eye', '--count', '2'], sampleHistoryCommand);
    expect(first.code).toBe(0);
    expect(first.out).toEqual(second.out);
    expect(first.out[0]).toMatch(
      /^sample: the first 2 of \d+ resolved things by the sha-256 of the seed "by eye" and their key$/
    );
    expect(first.out.filter((l) => /^(permit|case|building):/.test(l))).toHaveLength(2);
    const other = show(['--seed', 'another', '--count', '1'], sampleHistoryCommand);
    expect(other.out[0]).toContain('seed "another"');
  });

  it('uses a fixed default seed, printed', () => {
    const { out } = show(['--count', '1'], sampleHistoryCommand);
    expect(out[0]).toContain(`seed "${DEFAULT_SEED}"`);
  });

  it('keeps one kind with --kind, and refuses a kind that is not one', () => {
    const buildings = show(['--kind', 'building', '--count', '5'], sampleHistoryCommand);
    expect(buildings.code).toBe(0);
    expect(buildings.out[0]).toContain('of 2 building things');
    const heads = buildings.out.filter((l) => /^(permit|case|building):/.test(l));
    expect(heads).toHaveLength(2);
    for (const h of heads) expect(h).toContain('  building  ');
    expect(show(['--kind', 'bogus'], sampleHistoryCommand).code).toBe(2);
  });

  it('refuses an argument it does not read', () => {
    expect(show(['--count', '0'], sampleHistoryCommand).code).toBe(2);
    expect(show(['--seed'], sampleHistoryCommand).code).toBe(2);
    expect(show(['--limit', '3'], sampleHistoryCommand).code).toBe(2);
  });
});

describe('history show, of floor area and use', () => {
  const S = '201801010009';
  const C = '2016-000001PRJ';
  const root = mkdtempSync(join(tmpdir(), 'history-show-space-'));
  dirs.push(root);
  const claims = [
    ...useRow(S, {
      filed: '2018-01-01',
      issued: '2018-06-01',
      description: 'ADD 850 SF OFFICE; BUILDING IS 9,000 SF, 400 SF MADE HOMES',
      lot: '0001001'
    }),
    claim('datasf-planning-projects', kase(C), 'filed', {
      day: '2016-01-01',
      field: 'open_date',
      measure: 'planning-cases'
    }),
    claim('datasf-planning-floor-area', kase(C), 'status', {
      field: 'floor_area',
      measure: 'planning-cases',
      figures: { 'floorAreaBefore:office': 0, 'floorAreaAfter:office': 49999 }
    }),
    claim('hand-office-allocations', kase(C), 'entitled', {
      field: 'entry',
      measure: 'planning-cases',
      values: { entry: 'approved', period: '2016-2017' },
      figures: { officeAllocated: 49999 }
    }),
    claim('hand-offices-lost', permit(S), 'completed', {
      field: 'date',
      measure: 'planning-cases',
      figures: { 'floorAreaConvertedFrom:office': 700 }
    })
  ];
  const data = spaceRepo(root, claims, {
    space: {
      [`permit:${S}`]: { adds_floor_area: 0.95, before: holds('office'), after: holds('office') }
    },
    words: {
      [`permit:${S}`]: {
        '850 SF': { side: 'added', use: 'office' },
        '9,000 SF': { side: 'whole_after', use: 'office' },
        '400 SF': { side: 'converted', use: 'housing' }
      }
    }
  });
  groupHere(root, data);
  const code = writeHistory(root, data);
  const shown = (id: string): string => {
    const out: string[] = [];
    showHistoryCommand({ dataDir: data, args: [id], out: (l) => out.push(l), err: () => {} });
    return out.join('\n');
  };

  it('prints the uses, the four judgments with their chances, and the areas by use', () => {
    expect(code).toBe(0);
    const text = shown(`permit:${S}`);
    expect(text).toContain(`permit:${S}  space-alteration  state open`);
    expect(text).toContain('  uses before office; after office');
    expect(text).toContain(
      '  adds floor area yes (0.95, bar); removes floor area no (0.02, bar);' +
        ' changes use no (0.02, bar); homes from garage no (0.02, bar)'
    );
    expect(text).toContain('  square feet after: office 9,000');
    expect(text).toContain('  square feet added: office 850');
    expect(text).toContain('  square feet converted from: office 700');
    // The answer behind a size is printed beside the description's claim.
    expect(text).toContain(`area-words#permit:${S}#1  answered  counts 0.9  added 0.9  office 0.9`);
    expect(text).toContain('  answered  counts 0.9  converted to 0.9  housing 0.9');
    expect(text).not.toContain('(not in the evidence)');
    expect(text).not.toContain('stated adds');
  });

  it("prints a case's areas and its office entries, and a project's", () => {
    const text = shown(`case:${C}`);
    expect(text).toContain('  square feet before: office 0');
    expect(text).toContain('  square feet after: office 49,999');
    expect(text).toContain('officeAllocated 49999  at office-approved -  single');
    const project = shown(`project:case:${C}`);
    expect(project).toContain(`  floor area from case ${C}, which covers 0 buildings`);
    expect(project).toContain(`  office-approved 49,999 sq ft, no day, 2016-2017, case ${C}`);
  });
});
