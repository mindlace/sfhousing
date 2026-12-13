import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { repoRoot } from '../test/fixture';
import { currentKey, loadInputs } from './build';
import { commit, sourceClaim, type ClaimInput, type DerivedItem, type Evidence } from './claim';
import { CoverageAccumulator, coverageCommand, formatCoverage } from './coverage';
import { READERS } from './registry';
import { evidenceDir, writeEvidence, writeManifest } from './store';

const FILE = 'a'.repeat(64);
const one = (c: ReturnType<typeof sourceClaim>): Evidence => commit([c])[0];
function claim(over: Partial<ClaimInput> & { source: string; at: number }): Evidence {
  const { source, at, ...rest } = over;
  return one(
    sourceClaim({
      row: { source, file: FILE, row: at, key: null },
      tag: 'filed',
      about: { type: 'permit', id: '201901010001' },
      event: 'filed',
      day: { when: { day: '2019-03-04' }, rawWhen: '2019-03-04', implausible: null },
      field: null,
      measure: 'permit-desk',
      ...rest
    })
  );
}

const permitFiled2019 = claim({ source: 'datasf-permits-newcon', at: 0 });
const permitIssued2021 = claim({
  source: 'datasf-permits-newcon',
  at: 0,
  tag: 'issued',
  event: 'issued',
  day: { when: { day: '2021-06-01' }, rawWhen: '2021-06-01', implausible: null }
});
const sameCaseFiled2019 = claim({
  source: 'datasf-planning-projects',
  at: 0,
  about: { type: 'case', id: '2019-000001PRJ' },
  measure: 'planning-cases'
});
const caseFiled2019 = claim({
  source: 'datasf-planning-projects',
  at: 1,
  about: { type: 'case', id: '2019-000001PRJ' },
  measure: 'planning-cases'
});
const undatedStatus = claim({
  source: 'datasf-permits-newcon',
  at: 1,
  tag: 'status',
  event: 'status',
  day: null
});

const placeholder = (row: number): Evidence =>
  one(
    sourceClaim({
      row: { source: 'datasf-permits-newcon', file: FILE, row, key: `P${row}` },
      tag: 'filed',
      about: { type: 'permit', id: `20190101000${row}` },
      event: 'filed',
      day: {
        when: { day: '1900-01-01' },
        rawWhen: '1900-01-01',
        implausible: { rule: 'days/v1/placeholder', reason: 'no-date day' }
      },
      field: 'filed_date',
      measure: 'permit-desk'
    })
  );

const census = (sizeClass: string, homes: number, row: number): Evidence =>
  one(
    sourceClaim({
      row: { source: 'census-bps', file: FILE, row, key: '2024:1' },
      tag: `size:${sizeClass}`,
      about: { type: 'city', id: 'san-francisco' },
      event: 'yearly-total',
      day: { when: { year: 2024 }, rawWhen: '2024', implausible: null },
      field: sizeClass,
      measure: 'frozen-report',
      figures: { homes },
      values: { definition: 'census-bps-new-private-authorised', sizeClass }
    })
  );

describe('CoverageAccumulator', () => {
  it('counts claims and things by event and year, by source and by measure', () => {
    const a = new CoverageAccumulator();
    [permitFiled2019, permitIssued2021, sameCaseFiled2019, caseFiled2019, undatedStatus].forEach(
      (e) => a.add(e)
    );
    expect(a.rows().find((r) => r.event === 'filed' && r.year === 2019)).toEqual({
      event: 'filed',
      year: 2019,
      claims: 3,
      things: 2,
      bySource: { 'datasf-permits-newcon': 1, 'datasf-planning-projects': 2 },
      byMeasure: { 'permit-desk': 1, 'planning-cases': 2 },
      implausible: 0
    });
    expect(a.rows().at(-1)).toMatchObject({ event: 'status', year: null, claims: 1 });
    expect(a.rows().map((r) => `${r.event}:${r.year}`)).toEqual([
      'filed:2019',
      'issued:2021',
      'status:null'
    ]);
  });

  it('lists implausible days by source, field and rule with examples', () => {
    const a = new CoverageAccumulator();
    [0, 1, 2, 3].forEach((i) => a.add(placeholder(i)));
    a.add(permitFiled2019);
    expect(a.implausible()).toEqual([
      {
        source: 'datasf-permits-newcon',
        field: 'filed_date',
        rule: 'days/v1/placeholder',
        count: 4,
        examples: ['P0: 1900-01-01', 'P1: 1900-01-01', 'P2: 1900-01-01']
      }
    ]);
    expect(a.rows()[0].implausible).toBe(4);
  });

  it('sums yearly totals by definition', () => {
    const a = new CoverageAccumulator();
    [27, 26, 12, 705].forEach((h, i) => a.add(census(`c${i}`, h, i)));
    expect(a.totals()).toEqual([
      { definition: 'census-bps-new-private-authorised', year: 2024, homes: 770, claims: 4 }
    ]);
  });

  it('counts a derived item under derived', () => {
    const a = new CoverageAccumulator();
    const derived: DerivedItem = {
      id: 'd1',
      origin: 'derived',
      about: { type: 'permit', id: '201901010001' },
      event: 'filed',
      when: { day: '2019-03-04' },
      rawWhen: null,
      implausible: null,
      figures: {},
      values: {},
      link: null,
      rule: { id: 'r', version: 1 },
      from: ['x']
    };
    a.add(derived);
    expect(a.rows()[0]).toMatchObject({ claims: 1, byMeasure: { derived: 1 } });
  });
});

describe('formatCoverage', () => {
  const manifest = {
    key: 'k1',
    inputs: { sources: [], files: [] },
    sources: [{ id: 's1', rows: 5, claims: 7, skipped: { blank: 2 } }],
    builtAt: '2026-12-12T00:00:00.000Z'
  };
  const a = new CoverageAccumulator();
  [permitFiled2019, placeholder(0), census('c', 5, 0)].forEach((e) => a.add(e));
  const c = {
    key: 'k1',
    manifest,
    rows: a.rows(),
    implausible: a.implausible(),
    totals: a.totals()
  };

  it('prints the key, sources, events, totals and implausible days in order', () => {
    const text = formatCoverage(c, { markdown: false });
    const parts = [
      'evidence k1',
      's1 rows 5 claims 7 skipped blank=2',
      'filed',
      'census-bps-new',
      'days/v1/placeholder'
    ];
    const at = parts.map((s) => text.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
  });

  it('prints markdown tables', () => {
    const text = formatCoverage(c, { markdown: true });
    expect(text).toContain('| event | year |');
    expect(text).toContain('## ');
  });
});

describe('coverageCommand', () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  });
  const tmp = () => {
    const d = mkdtempSync(join(tmpdir(), 'reference-coverage-'));
    temps.push(d);
    return d;
  };
  async function run(cacheRoot: string, markdown = false) {
    const lines: string[] = [];
    const errs: string[] = [];
    const code = await coverageCommand({
      repoRoot,
      cacheRoot,
      markdown,
      out: (l) => lines.push(l),
      err: (l) => errs.push(l)
    });
    return { code, lines, errs };
  }

  it('says to build first when the evidence is absent', async () => {
    const { code, errs } = await run(tmp());
    expect(code).toBe(2);
    expect(errs.join('\n')).toContain('run npx tsx reference/cli.ts build');
    expect(errs.join('\n')).toContain('is not built');
  });

  it('reads the evidence back through the store and prints it', async () => {
    const root = tmp();
    const key = currentKey(repoRoot, loadInputs(repoRoot), READERS);
    const dir = evidenceDir(key, root);
    mkdirSync(dir, { recursive: true });
    await writeEvidence(dir, 'datasf-permits-newcon', [permitFiled2019, permitIssued2021]);
    writeManifest(dir, {
      key,
      inputs: { sources: [], files: [] },
      sources: [{ id: 'datasf-permits-newcon', rows: 2, claims: 2, skipped: {} }],
      builtAt: '2026-12-12T00:00:00.000Z'
    });
    const { code, lines } = await run(root);
    expect(code).toBe(0);
    const text = lines.join('\n');
    expect(text).toContain(`evidence ${key}`);
    expect(text).toContain('datasf-permits-newcon rows 2 claims 2');
    expect(text).toContain('issued');
  });
});
