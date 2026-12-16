import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GREENNESS_RULES, greennessCommand, judgePasses, readPasses, type Pass } from './greenness';

const pass = (day: string, site: number, control: number, cloud = 0): Pass => ({
  day,
  image: `S2A_10SEG_${day.replaceAll('-', '')}_0_L2A`,
  link: `https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/${day}`,
  siteGreenness: site,
  controlGreenness: control,
  cloudShare: cloud
});

/**
 * La Salle in the trial's shape: grown over to June 2020 (site about as green as the ground
 * beside it), cleared between 8 and 18 June 2020, bare since; two passes in the autumn and winter
 * of 2024 read far greener than the bare ground can be.
 */
const laSalle: Pass[] = [
  pass('2020-04-19', 0.47, 0.48),
  pass('2020-04-29', 0.46, 0.47),
  pass('2020-05-09', 0.45, 0.46),
  pass('2020-05-19', 0.44, 0.45),
  pass('2020-05-29', 0.45, 0.46),
  pass('2020-06-08', 0.45, 0.45),
  pass('2020-06-18', 0.18, 0.45),
  pass('2020-06-28', 0.17, 0.44),
  pass('2020-07-08', 0.16, 0.43),
  pass('2020-07-18', 0.16, 0.42),
  pass('2024-09-20', 0.15, 0.38),
  pass('2024-09-30', 0.15, 0.39),
  pass('2024-10-10', 0.16, 0.4),
  pass('2024-10-20', 0.16, 0.41),
  pass('2024-10-30', 0.7, 0.45),
  pass('2024-11-09', 0.17, 0.42),
  pass('2024-11-19', 0.18, 0.43),
  pass('2024-12-29', 0.19, 0.44),
  pass('2025-01-08', 0.19, 0.45),
  pass('2025-01-18', 0.2, 0.46),
  pass('2025-01-28', 0.62, 0.4),
  pass('2025-02-07', 0.2, 0.47),
  pass('2025-02-17', 0.21, 0.48)
];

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

  it("drops La Salle's two impossible passes and keeps the June 2020 change", () => {
    const judged = judgePasses(laSalle);
    const at = (day: string) => judged.find((p) => p.day === day)!;
    expect(judged.filter((p) => !p.kept).map((p) => [p.day, p.why])).toEqual([
      ['2024-10-30', 'impossible'],
      ['2025-01-28', 'impossible']
    ]);
    expect(at('2020-06-08').kept).toBe(true);
    expect(at('2020-06-08').ratio).toBeCloseTo(1.0, 2);
    expect(at('2020-06-18').kept).toBe(true);
    expect(at('2020-06-18').ratio).toBeCloseTo(0.4, 2);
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
  it('prints every pass judged, and exits 2 with no sentinel.csv', () => {
    const dir = mkdtempSync(join(tmpdir(), 'greenness-'));
    try {
      const out: string[] = [];
      const err: string[] = [];
      const run = () =>
        greennessCommand({
          cacheDir: dir,
          site: '0001001',
          out: (l) => out.push(l),
          err: (l) => err.push(l)
        });
      expect(run()).toBe(2);
      expect(err[0]).toContain('sentinel.csv');
      mkdirSync(join(dir, '0001001'));
      writeFileSync(
        join(dir, '0001001', 'sentinel.csv'),
        'day,image,link,site_greenness,control_greenness,cloud_share\n' +
          '2020-06-08,A,https://earth-search.aws.element84.com/v1/a,0.45,0.45,0\n' +
          '2020-06-18,B,https://earth-search.aws.element84.com/v1/b,0.18,0.45,0.2\n'
      );
      expect(run()).toBe(0);
      expect(out).toEqual([
        'day         ratio  site   control  cloud  judged           image',
        '2020-06-08  1.00   0.450  0.450    0.000  kept             A',
        '2020-06-18  0.40   0.180  0.450    0.200  cloud            B',
        '2 passes, 1 kept'
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
