import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  GREENNESS_RULES,
  greennessCommand,
  judgePasses,
  proposedPasses,
  readPasses,
  SATELLITE_CHANGE_RULES,
  satelliteChanges,
  type Pass
} from './greenness';

const pass = (
  day: string,
  site: number,
  control: number,
  cloud = 0,
  image = `S2A_10SEG_${day.replaceAll('-', '')}_0_L2A`
): Pass => ({
  day,
  image,
  link: `https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/${image}`,
  siteGreenness: site,
  controlGreenness: control,
  cloudShare: cloud
});

/**
 * La Salle (site 4591D144) as fetch.py measured it on 15 December 2026, with the trial's two
 * control points. The site was dry grass by May 2020, already much less green than the control,
 * and was cleared in June: the ratio falls from 0.60 (8 June) to 0.45 (18 June). The trial's
 * "1.0 then 0.4" and its "impossible" 2024-10-30 came from a faulty copy: Sentinel-2C scenes that
 * Earth Search marks as not offset-corrected though their values already are, so taking the
 * offset off again leaves NDVI over 1. 30 October 2024 has a sound S2A scene beside its S2C copy;
 * 28 January 2025 has only S2C copies.
 */
const laSalle: Pass[] = [
  pass('2020-04-14', 0.4771, 0.6357),
  pass('2020-04-24', 0.4018, 0.5476),
  pass('2020-05-04', 0.3547, 0.4982),
  pass('2020-05-24', 0.277, 0.4396),
  pass('2020-06-03', 0.2581, 0.4357),
  pass('2020-06-08', 0.2679, 0.4463),
  pass('2020-06-13', 0.2049, 0.3946),
  pass('2020-06-18', 0.1885, 0.4151),
  // The control dries fast at the season's turn, and the next pass is 70 days on.
  pass('2020-06-28', 0.1397, 0.2517),
  pass('2020-09-06', 0.116, 0.2646),
  pass('2020-09-16', 0.1354, 0.2673),
  pass('2024-09-30', 0.2073, 0.3762),
  pass('2024-10-05', 0.1925, 0.3721),
  pass('2024-10-30', 0.2178, 0.394),
  pass('2024-11-04', 0.2147, 0.4084),
  pass('2024-12-04', 0.2754, 0.5679),
  pass('2024-12-09', 0.3237, 0.597),
  pass('2024-12-19', 0.3595, 0.6321),
  pass('2025-01-08', 0.4741, 0.7627),
  pass('2025-01-13', 0.4651, 0.7739),
  pass('2025-01-18', 0.4174, 0.7201),
  pass('2025-01-23', 0.4623, 0.753),
  pass('2025-01-28', 4.8008, 2.0545, 0, 'S2C_10SEG_20250128_0_L2A')
];
/** The offset-error copy of 30 October 2024, as the trial took it. */
const faultyCopy = pass('2024-10-30', 1.511, 1.062, 0, 'S2C_10SEG_20241030_1_L2A');

describe('judgePasses', () => {
  it('drops a pass with cloud or shadow over 5% of the site', () => {
    const judged = judgePasses([
      pass('2021-03-01', 0.2, 0.4, 0.06),
      pass('2021-03-11', 0.2, 0.4, 0.05),
      pass('2021-03-21', 0.2, 0.4, 0)
    ]);
    expect(judged.map((p) => [p.day, p.kept, p.why])).toEqual([
      ['2021-03-01', false, 'cloud'],
      ['2021-03-11', true, null],
      ['2021-03-21', true, null]
    ]);
    expect(GREENNESS_RULES.maxCloudShare).toBe(0.05);
  });

  it("drops La Salle's impossible passes and keeps the June 2020 change", () => {
    const judged = judgePasses(laSalle);
    const at = (day: string) => judged.find((p) => p.day === day)!;
    expect(judged.filter((p) => !p.kept).map((p) => [p.day, p.why])).toEqual([
      ['2020-06-28', 'control-outlier'],
      ['2025-01-28', 'impossible']
    ]);
    expect(at('2020-06-08')).toMatchObject({ kept: true });
    expect(at('2020-06-08').ratio).toBeCloseTo(0.6, 2);
    expect(at('2020-06-18')).toMatchObject({ kept: true });
    expect(at('2020-06-18').ratio).toBeCloseTo(0.45, 2);
    expect(at('2024-10-30')).toMatchObject({ kept: true, image: 'S2A_10SEG_20241030_0_L2A' });
  });

  it('drops the offset-error copy of 2024-10-30 as impossible, and no neighbour counts it', () => {
    const withCopy = laSalle.map((p) => (p.day === '2024-10-30' ? faultyCopy : p));
    const judged = judgePasses(withCopy);
    const at = (day: string) => judged.find((p) => p.day === day)!;
    expect(at('2024-10-30')).toMatchObject({ kept: false, why: 'impossible' });
    // Its control (1.06) beside 4 November's (0.41) would make 4 November an outlier.
    expect(at('2024-11-04')).toMatchObject({ kept: true });
  });

  it('calls greenness outside -1 to 1, site or control, impossible', () => {
    const judged = judgePasses([
      pass('2022-05-01', 0.2, 0.4),
      pass('2022-05-06', 1.2, 0.41),
      pass('2022-05-11', 0.2, -1.1),
      pass('2022-05-16', 0.2, 0.42, 0.5),
      pass('2022-05-21', -0.3, 0.4)
    ]);
    expect(judged.map((p) => p.why)).toEqual([null, 'impossible', 'impossible', 'cloud', null]);
    expect(GREENNESS_RULES).toEqual({
      maxCloudShare: 0.05,
      controlWindowDays: 20,
      controlDeparture: 0.15,
      maxRatio: 1.3
    });
  });

  it('drops a pass whose control ground departs from the kept passes beside it', () => {
    const judged = judgePasses([
      pass('2022-05-01', 0.2, 0.4),
      pass('2022-05-11', 0.2, 0.41),
      pass('2022-05-21', 0.12, 0.2),
      pass('2022-05-31', 0.2, 0.42),
      pass('2022-06-10', 0.2, 0.4)
    ]);
    expect(judged.filter((p) => !p.kept).map((p) => [p.day, p.why])).toEqual([
      ['2022-05-21', 'control-outlier']
    ]);
  });

  it('gives no ratio and keeps nothing when the control has no greenness', () => {
    const [judged] = judgePasses([pass('2022-05-01', 0.2, 0)]);
    expect(judged).toMatchObject({ ratio: null, kept: false, why: 'impossible' });
  });

  it('returns the passes in day order', () => {
    const judged = judgePasses([pass('2022-05-11', 0.2, 0.4), pass('2022-05-01', 0.2, 0.4)]);
    expect(judged.map((p) => p.day)).toEqual(['2022-05-01', '2022-05-11']);
  });
});

describe('judgePasses, the control worst first', () => {
  it('does not let a hazy neighbour drop a sound pass', () => {
    // The median of a sound and a hazy neighbour is their mean, 0.18 from the sound 0.45: the
    // pass furthest out goes first, and the rest are judged again without it.
    const judged = judgePasses([
      pass('2020-10-01', 0.2, 0.45),
      pass('2020-10-06', 0.2, 0.47),
      pass('2020-10-11', 0.03, 0.08)
    ]);
    expect(judged.map((p) => [p.day, p.why])).toEqual([
      ['2020-10-01', null],
      ['2020-10-06', null],
      ['2020-10-11', 'control-outlier']
    ]);
  });

  it('does not let two lone passes drop each other', () => {
    const judged = judgePasses([pass('2020-10-01', 0.2, 0.45), pass('2020-10-06', 0.1, 0.2)]);
    expect(judged.map((p) => p.why)).toEqual([null, null]);
  });
});

describe('satelliteChanges', () => {
  const measured = judgePasses(
    readPasses(join(import.meta.dirname, '../test/fixtures/la-salle-sentinel.csv'))
  );
  const days = (passes: { day: string }[]) => passes.map((p) => p.day);

  it("gives R26 amended's numbers", () => {
    expect(SATELLITE_CHANGE_RULES).toEqual({
      beforeDays: 60,
      holdShare: 0.1,
      fallShare: 0.2,
      followers: 2,
      regrowthShare: 0.1,
      regrowthRun: 2,
      maxGapDays: 15
    });
  });

  it("gives La Salle's clearing of 8 to 18 June 2020 and its regrowth in spring 2024", () => {
    const changes = satelliteChanges(measured);
    expect(changes.clearing?.lastBefore?.day).toBe('2020-06-08');
    expect(changes.clearing?.firstAfter.day).toBe('2020-06-18');
    expect(days(proposedPasses(changes))).not.toContain('2020-06-13');
    const regrowth = days(changes.regrowth);
    expect(regrowth.filter((d) => d.startsWith('2024')).slice(0, 2)).toEqual([
      '2024-04-08',
      '2024-05-03'
    ]);
    expect(regrowth.filter((d) => d >= '2023-11-01' && d < '2024-04-01')).toEqual([]);
    expect(regrowth[0]).toBe('2021-05-04');
  });

  it('proposes for each year only its first and last pairs in a row', () => {
    const regrowth = days(satelliteChanges(measured).regrowth);
    const years = new Set(regrowth.map((d) => d.slice(0, 4)));
    for (const year of years) {
      const ofYear = regrowth.filter((d) => d.startsWith(year));
      expect(ofYear.length === 2 || ofYear.length === 4, `${year}: ${ofYear}`).toBe(true);
    }
    // A site that grows back and stays green: each year's first pair and last pair, no more.
    const every10 = (start: string, n: number) =>
      Array.from({ length: n }, (_, i) =>
        new Date(Date.parse(start) + i * 10 * 86_400_000).toISOString().slice(0, 10)
      );
    const series = [
      ...every10('2019-01-01', 40).map((d) => pass(d, 0.4, 0.5)),
      ...every10('2020-02-05', 3).map((d) => pass(d, 0.1, 0.5)),
      ...every10('2020-03-06', 80).map((d) => pass(d, 0.45, 0.5))
    ];
    const grown = days(satelliteChanges(judgePasses(series)).regrowth);
    expect(grown.filter((d) => d.startsWith('2021'))).toEqual([
      '2021-01-10',
      '2021-01-20',
      '2021-12-16',
      '2021-12-26'
    ]);
  });

  it('proposes nothing with no fall, and only kept passes', () => {
    const flat = judgePasses(
      Array.from({ length: 12 }, (_, i) =>
        pass(`2021-0${1 + Math.floor(i / 3)}-${String(1 + (i % 3) * 9).padStart(2, '0')}`, 0.3, 0.5)
      )
    );
    expect(satelliteChanges(flat)).toEqual({ clearing: null, regrowth: [] });
  });
});

describe('readPasses', () => {
  it("reads fetch.py's sentinel.csv", () => {
    const dir = mkdtempSync(join(tmpdir(), 'greenness-'));
    try {
      const path = join(dir, 'sentinel.csv');
      writeFileSync(
        path,
        'day,image,link,site_greenness,control_greenness,cloud_share\n' +
          '2020-06-08,S2B_X,https://earth-search.aws.element84.com/v1/x,0.452,0.451,0.0\n'
      );
      expect(readPasses(path)).toEqual([
        {
          day: '2020-06-08',
          image: 'S2B_X',
          link: 'https://earth-search.aws.element84.com/v1/x',
          siteGreenness: 0.452,
          controlGreenness: 0.451,
          cloudShare: 0
        }
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a file with another header', () => {
    const dir = mkdtempSync(join(tmpdir(), 'greenness-'));
    try {
      const path = join(dir, 'sentinel.csv');
      writeFileSync(path, 'date,ndvi\n2020-06-08,0.4\n');
      expect(() => readPasses(path)).toThrow(/header/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('greennessCommand', () => {
  it("prints every pass judged from the role's own sentinel.csv, and exits 2 with none", () => {
    const dir = mkdtempSync(join(tmpdir(), 'greenness-'));
    try {
      const out: string[] = [];
      const err: string[] = [];
      const run = () =>
        greennessCommand({
          cacheDir: dir,
          site: '0001001',
          role: 'second',
          out: (l) => out.push(l),
          err: (l) => err.push(l)
        });
      expect(run()).toBe(2);
      expect(err[0]).toContain(join('0001001', 'second', 'sentinel.csv'));
      mkdirSync(join(dir, '0001001', 'first'), { recursive: true });
      writeFileSync(join(dir, '0001001', 'first', 'sentinel.csv'), 'not this one\n');
      expect(run()).toBe(2);
      mkdirSync(join(dir, '0001001', 'second'));
      writeFileSync(
        join(dir, '0001001', 'second', 'sentinel.csv'),
        'day,image,link,site_greenness,control_greenness,cloud_share\n' +
          '2020-06-08,A,https://earth-search.aws.element84.com/v1/a,0.45,0.45,0\n' +
          '2020-06-18,B,https://earth-search.aws.element84.com/v1/b,0.18,0.45,0.2\n'
      );
      expect(run()).toBe(0);
      expect(out).toEqual([
        'day         ratio  site   control  cloud  judged           image',
        '2020-06-08  1.00   0.450  0.450    0.000  kept             A',
        '2020-06-18  0.40   0.180  0.450    0.200  cloud            B',
        '2 passes, 1 kept',
        'clearing: none proposed',
        'regrowth: none proposed'
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
